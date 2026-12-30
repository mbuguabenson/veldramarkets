// @ts-nocheck — interacts directly with Deriv WebSocket API and bot-skeleton observer
import { api_base, observer as globalObserver } from '@/external/bot-skeleton';
import { onApiMessage, onConnectionRestored, sendPurchase } from '@/external/bot-skeleton/services/api/connection-bus';
import { isSpeedModeEnabled } from '@/utils/speed-mode';
import {
    getDirectTradeBlockReason,
    getNextMartingaleStake,
    validateTerminalStake,
} from '@/utils/terminal-direct-risk';

export type TDirectEngineConfig = {
    symbol: string;
    contractType: string;
    stake: number;
    currency: string;
    balance?: number;
    duration: number;
    durationUnit: string;
    prediction?: number;
    barrier?: string;
    martingale?: number;
    takeProfit?: number;
    stopLoss?: number;
    getAvailableBalance?: () => number;
    onLog?: (text: string, tone?: 'info' | 'ok' | 'warn' | 'err') => void;
    onTradeSettled?: (info: {
        contractId: string;
        profit: number;
        won: boolean;
        totalProfit: number;
        runs: number;
        wins: number;
        losses: number;
    }) => void;
    maxStake?: number;
    maxOpenContracts?: number;
    maxMartingaleSteps?: number;
    onStatusChange?: (status: 'idle' | 'running' | 'paused' | 'stopped' | 'reconciling') => void;
    shouldAllowTrade?: () => { allow: boolean; reason?: string };
};

const NEEDS_PREDICTION = new Set(['DIGITOVER', 'DIGITUNDER', 'DIGITDIFF', 'DIGITMATCH']);
const NEEDS_BARRIER = new Set(['HIGHER', 'LOWER', 'CALLE', 'PUTE', 'TOUCH', 'NOTOUCH']);

const normalizeContractType = (ct: string): string => {
    const u = (ct || '').toUpperCase().trim();
    return u || 'DIGITEVEN';
};

export class TerminalDirectEngine {
    private running = false;
    private paused = false;
    private inFlightOrder = false;
    private activeContracts = new Map<string, { boughtAt: number; stake: number; lastUpdateAt: number }>();
    private settlingContracts = new Map<string, { boughtAt: number; stake: number; lastUpdateAt: number }>();
    private openContractCapWarned = false;
    private config: TDirectEngineConfig | null = null;
    private baseStake = 1;
    private currentStake = 1;
    private martingaleSteps = 0;
    private inFlightStake = 0;
    private unknownPurchase = false;
    private totalProfit = 0;
    private runs = 0;
    private wins = 0;
    private losses = 0;
    private lastBoughtEpoch: number | null = null;
    private lastBoughtSymbol: string | null = null;
    private lastSeenEpoch: number | null = null;
    private tickSubId: string | null = null;
    private msgSub: { unsubscribe?: () => void } | null = null;
    private restoreSub: { unsubscribe?: () => void } | null = null;
    private watchdogTimer: ReturnType<typeof setInterval> | null = null;
    private lastActivityAt = 0;
    private stopEventRequested = false;
    private stopEventEmitted = false;

    isRunning(): boolean {
        return this.running;
    }

    isPaused(): boolean {
        return this.paused;
    }

    hasOpenContract(): boolean {
        return this.inFlightOrder || this.activeContracts.size > 0 || this.settlingContracts.size > 0;
    }

    getStats() {
        return {
            totalProfit: this.totalProfit,
            runs: this.runs,
            wins: this.wins,
            losses: this.losses,
            currentStake: this.currentStake,
        };
    }

    private getAvailableBalance(): number | undefined {
        const balance = Number(this.config?.getAvailableBalance?.() ?? this.config?.balance);
        return Number.isFinite(balance) ? balance : undefined;
    }

    private getMaxStake(): number {
        const balance = this.getAvailableBalance();
        const configuredMax = Number(this.config?.maxStake);
        if (balance !== undefined) {
            return Number.isFinite(configuredMax) ? Math.min(configuredMax, balance) : balance;
        }
        return Number.isFinite(configuredMax) ? configuredMax : this.baseStake;
    }

    /**
     * Hot-patch live config (prediction, symbol, contractType, stake, TP/SL, martingale)
     * with ZERO restart delay — applies immediately on the very next tick.
     */
    updateConfig(patch: Partial<TDirectEngineConfig>) {
        if (!this.config) return;
        if (patch.contractType?.trim().toUpperCase() === 'BOTH') {
            this.pause('Contract type “both” is not supported by Direct CMD.');
            return;
        }
        if (patch.stake !== undefined) {
            const stakeError = validateTerminalStake(
                patch.stake,
                patch.currency || this.config.currency,
                patch.balance ?? this.getAvailableBalance()
            );
            if (stakeError) {
                this.pause(`Invalid stake: ${stakeError}`);
                return;
            }
        }
        const prevSym = this.config.symbol;
        const previousBaseStake = this.baseStake;
        this.config = { ...this.config, ...patch };
        if (typeof patch.stake === 'number' && Number.isFinite(patch.stake) && patch.stake > 0) {
            this.baseStake = patch.stake;
            if (this.config.maxStake === previousBaseStake * 2) {
                this.config.maxStake = this.baseStake * 2;
            }
            if (this.activeContracts.size === 0 && this.runs === 0) {
                this.currentStake = patch.stake;
            }
        }
        if (this.running && patch.symbol && patch.symbol !== prevSym) {
            this.subscribeTicks(patch.symbol);
        }
    }

    start(cfg: TDirectEngineConfig): boolean {
        if (cfg.contractType?.trim().toUpperCase() === 'BOTH') {
            cfg.onLog?.('[CMD] Contract type "both" is unsupported in Direct CMD; choose one contract side.', 'err');
            cfg.onStatusChange?.('stopped');
            return false;
        }
        if (this.running || this.activeContracts.size > 0 || this.inFlightOrder) this.stop(false);
        if (this.unknownPurchase) {
            cfg.onLog?.('[CMD] Start blocked: a purchase result is unknown and must be reconciled first.', 'err');
            cfg.onStatusChange?.('reconciling');
            return false;
        }
        if (this.settlingContracts.size > 0 || this.inFlightOrder) {
            cfg.onLog?.('[CMD] Start blocked: existing contracts must settle before restarting.', 'warn');
            cfg.onStatusChange?.('stopped');
            return false;
        }
        const baseStake = Number(cfg.stake);
        const availableBalance = Number(cfg.getAvailableBalance?.() ?? cfg.balance);
        const stakeError = validateTerminalStake(baseStake, cfg.currency, availableBalance);
        if (stakeError) {
            cfg.onLog?.(`[CMD] Start blocked: ${stakeError}`, 'err');
            cfg.onStatusChange?.('stopped');
            return false;
        }
        const maxStake = Number(cfg.maxStake);
        const maxOpenContracts = Number(cfg.maxOpenContracts);
        const maxMartingaleSteps = Number(cfg.maxMartingaleSteps);
        this.config = {
            ...cfg,
            contractType: normalizeContractType(cfg.contractType),
            maxStake:
                Number.isFinite(maxStake) && maxStake >= baseStake
                    ? Math.min(maxStake, availableBalance)
                    : availableBalance,
            maxOpenContracts:
                Number.isInteger(maxOpenContracts) && maxOpenContracts > 0 ? maxOpenContracts : 2,
            maxMartingaleSteps:
                Number.isInteger(maxMartingaleSteps) && maxMartingaleSteps >= 0
                    ? maxMartingaleSteps
                    : Number.POSITIVE_INFINITY,
        };
        this.baseStake = baseStake;
        this.currentStake = this.baseStake;
        this.martingaleSteps = 0;
        this.totalProfit = 0;
        this.runs = 0;
        this.wins = 0;
        this.losses = 0;
        this.lastBoughtEpoch = null;
        this.lastBoughtSymbol = null;
        this.lastSeenEpoch = null;
        this.activeContracts.clear();
        this.stopEventRequested = false;
        this.stopEventEmitted = false;
        this.running = true;
        this.paused = false;
        this.lastActivityAt = Date.now();

        this.attachListeners();
        this.subscribeTicks(this.config.symbol);

        globalObserver.emit('bot.running');
        this.config.onStatusChange?.('running');
        this.config.onLog?.(
            `[CMD] Started direct execution: ${this.config.symbol} · ${this.config.contractType}${
                NEEDS_PREDICTION.has(this.config.contractType) && this.config.prediction !== undefined
                    ? ` #${this.config.prediction}`
                    : ''
            } · Stake ${this.baseStake.toFixed(2)} ${this.config.currency}`,
            'ok'
        );

        // Fire immediately if connection is live and we're allowed to trade
        this.tryBuyNextTick(this.lastSeenEpoch ?? undefined);
        return true;
    }

    pause(reason?: string) {
        if (!this.running || this.paused) return;
        this.paused = true;
        this.config?.onStatusChange?.('paused');
        if (reason) this.config?.onLog?.(`[CMD] PAUSED: ${reason}`, 'warn');
    }

    resume(reason?: string) {
        if (!this.running || !this.paused) return;
        this.paused = false;
        this.config?.onStatusChange?.('running');
        if (reason) this.config?.onLog?.(`[CMD] RESUMED: ${reason}`, 'ok');
        this.tryBuyNextTick(this.lastSeenEpoch ?? undefined);
    }

    stop(emitStop = true, reason?: string) {
        const wasRunning = this.running;
        this.running = false;
        this.paused = false;
        this.activeContracts.forEach((contract, contractId) => this.settlingContracts.set(contractId, contract));
        this.activeContracts.clear();
        this.detachListeners(this.settlingContracts.size > 0 || this.inFlightOrder);
        this.forgetTicks();
        if (wasRunning || emitStop) {
            this.stopEventRequested = true;
            this.config?.onStatusChange?.('stopped');
            if (reason) this.config?.onLog?.(`[CMD] STOPPED: ${reason}`, 'warn');
            this.emitStopWhenSettled();
        }
    }

    private emitStopWhenSettled() {
        if (
            this.stopEventRequested &&
            !this.stopEventEmitted &&
            !this.running &&
            !this.inFlightOrder &&
            this.activeContracts.size === 0 &&
            this.settlingContracts.size === 0
        ) {
            this.stopEventEmitted = true;
            globalObserver.emit('bot.stop');
        }
    }

    private attachListeners() {
        this.detachListeners();

        this.msgSub = onApiMessage(({ data }) => {
            if (!data) return;

            if (data.msg_type === 'tick' && data.tick) {
                if (!this.running) return;
                if (data.tick.symbol !== this.config?.symbol) return;
                const epoch = Number(data.tick.epoch);
                if (Number.isFinite(epoch)) {
                    this.lastSeenEpoch = epoch;
                }
                if (data.tick.id && !this.tickSubId) {
                    this.tickSubId = data.tick.id;
                }
                this.lastActivityAt = Date.now();
                const speedMode = isSpeedModeEnabled();
                // In Speed Mode (1T), buy on EVERY new tick even while previous contract(s) are still open!
                // In normal mode, wait until the open contract settles.
                if (!this.paused && !this.inFlightOrder && (speedMode || this.activeContracts.size === 0)) {
                    this.tryBuyNextTick(Number.isFinite(epoch) ? epoch : undefined);
                }
                return;
            }

            if (data.msg_type === 'proposal_open_contract' && data.proposal_open_contract) {
                const poc = data.proposal_open_contract;
                const cid = String(poc.contract_id || '');
                const tracked = this.activeContracts.get(cid) || this.settlingContracts.get(cid);
                if (!tracked) return;
                const now = Date.now();
                tracked.lastUpdateAt = now;
                this.lastActivityAt = now;

                // Post EVERY update of EVERY contract to Run Panel / Transactions / Summary
                globalObserver.emit('bot.contract', {
                    accountID: api_base.account_info?.loginid || '',
                    ...poc,
                });

                if (poc.is_sold) {
                    const profit = Number(poc.profit) || 0;
                    const won = profit > 0;
                    this.activeContracts.delete(cid);
                    this.settlingContracts.delete(cid);
                    this.openContractCapWarned = false;
                    this.runs += 1;
                    this.totalProfit += profit;
                    if (won && this.running) {
                        this.wins += 1;
                        this.currentStake = this.baseStake;
                        this.martingaleSteps = 0;
                    } else if (!won && this.running) {
                        this.losses += 1;
                        const mult = Number(this.config?.martingale);
                        if (Number.isFinite(mult) && mult > 1) {
                            const progression = getNextMartingaleStake(
                                this.currentStake,
                                mult,
                                this.baseStake,
                                this.martingaleSteps,
                                this.getMaxStake(),
                                Number(this.config?.maxMartingaleSteps)
                            );
                            if ('reason' in progression) {
                                this.stop(true, `Martingale limit reached (${progression.reason})`);
                            } else {
                                this.currentStake = progression.stake;
                                this.martingaleSteps = progression.steps;
                            }
                        } else {
                            this.currentStake = this.baseStake;
                            this.martingaleSteps = 0;
                        }
                    } else if (won) {
                        this.wins += 1;
                    } else {
                        this.losses += 1;
                    }

                    globalObserver.emit('contract.status', {
                        id: 'contract.sold',
                        data: poc.transaction_ids?.sell || cid,
                        contract: poc,
                    });

                    this.config?.onTradeSettled?.({
                        contractId: cid,
                        profit,
                        won,
                        totalProfit: this.totalProfit,
                        runs: this.runs,
                        wins: this.wins,
                        losses: this.losses,
                    });

                    // Check direct TP / SL immediately (zero latency)
                    const tp = Number(this.config?.takeProfit);
                    const sl = Number(this.config?.stopLoss);
                    if (Number.isFinite(tp) && tp > 0 && this.totalProfit >= tp) {
                        this.stop(true, `Take Profit hit (+${this.totalProfit.toFixed(2)} ${this.config?.currency})`);
                        return;
                    }
                    if (Number.isFinite(sl) && sl > 0 && this.totalProfit <= -sl) {
                        this.stop(true, `Stop Loss hit (${this.totalProfit.toFixed(2)} ${this.config?.currency})`);
                        return;
                    }
                    if (!this.running && this.settlingContracts.size === 0 && !this.inFlightOrder) {
                        this.detachListeners();
                    }
                    this.emitStopWhenSettled();
                }
            }
        });

        this.restoreSub = onConnectionRestored(() => {
            if (!this.running || !this.config) return;
            this.config.onLog?.('[CMD] Connection restored — resyncing ticks & open contracts...', 'info');
            this.subscribeTicks(this.config.symbol);
            if (api_base.api) {
                const contracts = new Map([...this.settlingContracts, ...this.activeContracts]);
                contracts.forEach((_, cid) => {
                    Promise.resolve(
                        api_base.api.send({ proposal_open_contract: 1, contract_id: cid, subscribe: 1 })
                    ).catch(() => {});
                });
            }
            if (!this.paused && (isSpeedModeEnabled() || this.activeContracts.size === 0)) {
                this.tryBuyNextTick(this.lastSeenEpoch ?? undefined);
            }
        });

        // Watchdog: recovers ANY stalled open contract or silent tick feed automatically
        this.watchdogTimer = setInterval(() => {
            if (!this.running || !this.config || !api_base.api) return;
            const now = Date.now();
            this.activeContracts.forEach((info, cid) => {
                if (now - info.lastUpdateAt > 4000) {
                    info.lastUpdateAt = now;
                    Promise.resolve(
                        api_base.api.send({ proposal_open_contract: 1, contract_id: cid })
                    ).catch(() => {});
                }
            });
            if (now - this.lastActivityAt > 7000) {
                this.lastActivityAt = now;
                this.subscribeTicks(this.config.symbol);
            }
        }, 2500);
    }

    private detachListeners(keepContractMessages = false) {
        if (!keepContractMessages) {
            this.msgSub?.unsubscribe?.();
            this.msgSub = null;
        }
        this.restoreSub?.unsubscribe?.();
        this.restoreSub = null;
        if (this.watchdogTimer) {
            clearInterval(this.watchdogTimer);
            this.watchdogTimer = null;
        }
    }

    private async subscribeTicks(symbol: string) {
        this.forgetTicks();
        if (!api_base.api || api_base.api.connection?.readyState !== 1) return;
        try {
            const res = await api_base.api.send({ ticks: symbol, subscribe: 1 });
            if (res?.subscription?.id) {
                this.tickSubId = res.subscription.id;
            }
            if (res?.tick?.epoch) {
                this.lastSeenEpoch = Number(res.tick.epoch);
            }
        } catch (err) {
            // AlreadySubscribed is harmless — global onApiMessage still delivers ticks
            if (err?.error?.code !== 'AlreadySubscribed') {
                this.config?.onLog?.(`[CMD] Tick sub warning: ${err?.error?.message || 'retrying'}`, 'warn');
            }
        }
    }

    private forgetTicks() {
        if (this.tickSubId && api_base.api?.connection?.readyState === 1) {
            const id = this.tickSubId;
            this.tickSubId = null;
            Promise.resolve(api_base.api.send({ forget: id })).catch(() => {});
        }
    }

    private async tryBuyNextTick(epoch?: number) {
        const speedMode = isSpeedModeEnabled();
        if (!this.running || this.paused || this.inFlightOrder || !this.config) return;
        if (!speedMode && (this.activeContracts.size > 0 || this.settlingContracts.size > 0)) return;
        if (!api_base.api || api_base.api.connection?.readyState !== 1) return;

        // Live signal / weakening check right before every buy
        if (this.config.shouldAllowTrade) {
            const gate = this.config.shouldAllowTrade();
            if (!gate.allow) {
                this.pause(gate.reason || 'Signal not valid');
                return;
            }
        }

        // Duplicate-tick guard: never send two orders on the same tick epoch for the same symbol
        if (
            epoch !== undefined &&
            this.lastBoughtEpoch === epoch &&
            this.lastBoughtSymbol === this.config.symbol
        ) {
            return;
        }

        const ct = normalizeContractType(this.config.contractType);
        if (ct === 'BOTH') {
            this.stop(true, 'Contract type "both" is unsupported in Direct CMD.');
            return;
        }
        const amount = Number(this.currentStake.toFixed(2));
        const availableBalance = this.getAvailableBalance();
        const stakeError = validateTerminalStake(amount, this.config.currency, availableBalance);
        if (stakeError) {
            this.stop(true, `Purchase blocked: ${stakeError}`);
            return;
        }
        const openStake =
            [...this.activeContracts.values(), ...this.settlingContracts.values()].reduce(
                (total, contract) => total + contract.stake,
                0
            ) + this.inFlightStake;
        const openContracts = this.activeContracts.size + this.settlingContracts.size + (this.inFlightOrder ? 1 : 0);
        const blockedReason = getDirectTradeBlockReason({
            stake: amount,
            maxStake: this.getMaxStake(),
            openContracts,
            maxOpenContracts: Number(this.config.maxOpenContracts),
            settledProfit: this.totalProfit,
            openStake,
            balance: availableBalance,
            stopLoss: this.config.stopLoss,
        });
        if (blockedReason) {
            if (blockedReason === 'MAX_OPEN_CONTRACTS') {
                if (!this.openContractCapWarned) {
                    this.config.onLog?.('[CMD] Entry held: maximum open contracts reached.', 'warn');
                    this.openContractCapWarned = true;
                }
                return;
            }
            this.stop(true, `Purchase blocked by risk limit (${blockedReason})`);
            return;
        }
        const params: Record<string, unknown> = {
            amount,
            basis: 'stake',
            contract_type: ct,
            currency: this.config.currency || 'USD',
            duration: Math.max(1, Math.floor(Number(this.config.duration) || 1)),
            duration_unit: this.config.durationUnit || 't',
            underlying_symbol: this.config.symbol,
        };

        if (NEEDS_PREDICTION.has(ct) && this.config.prediction !== undefined) {
            params.barrier = String(Math.max(0, Math.min(9, Math.floor(Number(this.config.prediction)))));
        } else if (NEEDS_BARRIER.has(ct) && this.config.barrier !== undefined && this.config.barrier !== '') {
            params.barrier = String(this.config.barrier);
        }

        const buyReq = {
            buy: '1',
            price: Number(Math.max(amount, amount * 1.05).toFixed(2)),
            parameters: params,
        };

        this.inFlightOrder = true;
        this.inFlightStake = amount;
        this.lastBoughtEpoch = epoch ?? null;
        this.lastBoughtSymbol = this.config.symbol;
        this.lastActivityAt = Date.now();

        globalObserver.emit('contract.status', {
            id: 'contract.purchase_sent',
            data: amount,
        });

        try {
            const res = await sendPurchase(
                api_base.api,
                buyReq,
                'Connection dropped during direct order. Check open positions before restarting.'
            );
            const buy = res?.buy;
            if (!buy?.contract_id) {
                throw new Error(res?.error?.message || 'Order rejected without contract ID');
            }
            const cid = String(buy.contract_id);
            const now = Date.now();
            const contract = { boughtAt: now, stake: amount, lastUpdateAt: now };
            if (this.running) this.activeContracts.set(cid, contract);
            else this.settlingContracts.set(cid, contract);
            globalObserver.emit('contract.status', {
                id: 'contract.purchase_received',
                data: buy.transaction_id,
                buy,
            });
            // Subscribe directly to THIS contract's updates so every overlapping trade posts cleanly
            Promise.resolve(
                api_base.api.send({ proposal_open_contract: 1, contract_id: buy.contract_id, subscribe: 1 })
            ).catch(() => {});
        } catch (err) {
            const msg = err?.error?.message || err?.message || String(err);
            const code = err?.error?.code || '';
            this.config?.onLog?.(`[CMD] Order error (${code || 'NET'}): ${msg}`, 'err');
            if (code === 'PurchaseUnknown') {
                this.unknownPurchase = true;
                this.running = false;
                this.paused = false;
                this.detachListeners(this.settlingContracts.size > 0 || this.activeContracts.size > 0);
                this.forgetTicks();
                this.stopEventRequested = true;
                this.config?.onStatusChange?.('reconciling');
                this.config?.onLog?.(
                    '[CMD] Trading locked: verify open contracts and account history before starting again.',
                    'err'
                );
            } else if (code === 'InvalidToken' || code === 'InsufficientBalance') {
                this.stop(true, msg);
            } else {
                // Allow retry on the very next tick instead of hanging
                this.lastBoughtEpoch = null;
            }
        } finally {
            this.inFlightOrder = false;
            this.inFlightStake = 0;
            this.emitStopWhenSettled();
            if (!this.running && this.activeContracts.size === 0 && this.settlingContracts.size === 0) {
                this.detachListeners();
            }
        }
    }
}

export const terminalDirectEngine = new TerminalDirectEngine();
