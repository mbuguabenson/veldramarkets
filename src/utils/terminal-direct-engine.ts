// @ts-nocheck — interacts directly with Deriv WebSocket API and bot-skeleton observer
import { api_base, observer as globalObserver } from '@/external/bot-skeleton';
import { onApiMessage, onConnectionRestored, sendPurchase } from '@/external/bot-skeleton/services/api/connection-bus';
import { isSpeedModeEnabled } from '@/utils/speed-mode';

export type TDirectEngineConfig = {
    symbol: string;
    contractType: string;
    stake: number;
    currency: string;
    duration: number;
    durationUnit: string;
    prediction?: number;
    barrier?: string;
    martingale?: number;
    takeProfit?: number;
    stopLoss?: number;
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
    onStatusChange?: (status: 'idle' | 'running' | 'paused' | 'stopped') => void;
    shouldAllowTrade?: () => { allow: boolean; reason?: string };
};

const NEEDS_PREDICTION = new Set(['DIGITOVER', 'DIGITUNDER', 'DIGITDIFF', 'DIGITMATCH']);
const NEEDS_BARRIER = new Set(['HIGHER', 'LOWER', 'CALLE', 'PUTE', 'TOUCH', 'NOTOUCH']);

const normalizeContractType = (ct: string): string => {
    const u = (ct || '').toUpperCase().trim();
    if (!u || u === 'BOTH') return 'DIGITEVEN';
    return u;
};

class TerminalDirectEngine {
    private running = false;
    private paused = false;
    private inFlightOrder = false;
    private activeContracts = new Map<string, { boughtAt: number; stake: number; lastUpdateAt: number }>();
    private config: TDirectEngineConfig | null = null;
    private baseStake = 1;
    private currentStake = 1;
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

    isRunning(): boolean {
        return this.running;
    }

    isPaused(): boolean {
        return this.paused;
    }

    hasOpenContract(): boolean {
        return this.activeContracts.size > 0;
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

    /**
     * Hot-patch live config (prediction, symbol, contractType, stake, TP/SL, martingale)
     * with ZERO restart delay — applies immediately on the very next tick.
     */
    updateConfig(patch: Partial<TDirectEngineConfig>) {
        if (!this.config) return;
        const prevSym = this.config.symbol;
        this.config = { ...this.config, ...patch };
        if (typeof patch.stake === 'number' && Number.isFinite(patch.stake) && patch.stake > 0) {
            this.baseStake = patch.stake;
            if (this.activeContracts.size === 0 && this.runs === 0) {
                this.currentStake = patch.stake;
            }
        }
        if (this.running && patch.symbol && patch.symbol !== prevSym) {
            this.subscribeTicks(patch.symbol);
        }
    }

    start(cfg: TDirectEngineConfig) {
        this.stop(false);
        this.config = {
            ...cfg,
            contractType: normalizeContractType(cfg.contractType),
        };
        this.baseStake = Math.max(0.35, Number(cfg.stake) || 1);
        this.currentStake = this.baseStake;
        this.totalProfit = 0;
        this.runs = 0;
        this.wins = 0;
        this.losses = 0;
        this.lastBoughtEpoch = null;
        this.lastBoughtSymbol = null;
        this.lastSeenEpoch = null;
        this.activeContracts.clear();
        this.inFlightOrder = false;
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
        this.inFlightOrder = false;
        this.activeContracts.clear();
        this.detachListeners();
        this.forgetTicks();
        if (wasRunning || emitStop) {
            globalObserver.emit('bot.stop');
            this.config?.onStatusChange?.('stopped');
            if (reason) this.config?.onLog?.(`[CMD] STOPPED: ${reason}`, 'warn');
        }
    }

    private attachListeners() {
        this.detachListeners();

        this.msgSub = onApiMessage(({ data }) => {
            if (!data || !this.running) return;

            if (data.msg_type === 'tick' && data.tick) {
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
                const tracked = this.activeContracts.get(cid);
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
                    this.runs += 1;
                    this.totalProfit += profit;
                    if (won) {
                        this.wins += 1;
                        this.currentStake = this.baseStake;
                    } else {
                        this.losses += 1;
                        const mult = Number(this.config?.martingale);
                        if (Number.isFinite(mult) && mult > 1) {
                            this.currentStake = Number((this.currentStake * mult).toFixed(2));
                        } else {
                            this.currentStake = this.baseStake;
                        }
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
                }
            }
        });

        this.restoreSub = onConnectionRestored(() => {
            if (!this.running || !this.config) return;
            this.config.onLog?.('[CMD] Connection restored — resyncing ticks & open contracts...', 'info');
            this.subscribeTicks(this.config.symbol);
            if (api_base.api) {
                this.activeContracts.forEach((_, cid) => {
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

    private detachListeners() {
        this.msgSub?.unsubscribe?.();
        this.msgSub = null;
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
        if (!speedMode && this.activeContracts.size > 0) return;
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
        const amount = Number(this.currentStake.toFixed(2));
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
            if (!this.running) return;
            const buy = res?.buy;
            if (!buy?.contract_id) {
                throw new Error(res?.error?.message || 'Order rejected without contract ID');
            }
            const cid = String(buy.contract_id);
            const now = Date.now();
            this.activeContracts.set(cid, { boughtAt: now, stake: amount, lastUpdateAt: now });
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
            if (code === 'InvalidToken' || code === 'InsufficientBalance') {
                this.stop(true, msg);
            } else {
                // Allow retry on the very next tick instead of hanging
                this.lastBoughtEpoch = null;
            }
        } finally {
            this.inFlightOrder = false;
        }
    }
}

export const terminalDirectEngine = new TerminalDirectEngine();
