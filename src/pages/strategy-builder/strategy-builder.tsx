// @ts-nocheck — integrates with existing vendored MobX stores
import React from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { botNotification } from '@/components/bot-notification/bot-notification';
import SmartEntryPanel from '@/components/smart-entry-panel';
import { emitTradeTargetResult } from '@/components/trade-target-modal';
import { DBOT_TABS } from '@/constants/bot-contents';
import { run_panel as run_panel_tabs } from '@/constants/run-panel';
import { api_base, observer as globalObserver } from '@/external/bot-skeleton';
import { save_types } from '@/external/bot-skeleton/constants';
import { load } from '@/external/bot-skeleton/scratch/utils';
import {
    CONNECTION_STATUS,
    connectionStatus$,
} from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import useNavigatorOnline from '@/hooks/useNavigatorOnline';
import { useStore } from '@/hooks/useStore';
import { MASKED_BALANCE, useBalanceVisibility } from '@/utils/balance-visibility';
import { scanBestMarkets, TMarketScore } from '@/utils/best-market-scanner';
import { formatCountdown, getRealClockWindow, useRealClockWindow } from '@/utils/clock-window';
import { getExistingRunnerAction } from '@/utils/runner-recovery';
import { useLiveTickStream } from '@/utils/live-tick-stream';
import { registerTabRunner, RUN_SYNC_EVENTS, setRunSyncStatus } from '@/utils/run-sync';
import {
    createEntryTracker,
    DEFAULT_SMART_ENTRY,
    evaluateSmartEntry,
    shouldPauseEvenOddBurst,
    shouldPauseForWeakSignal,
    syncSmartEntryWithTrade,
    TSmartEntryConfig,
} from '@/utils/smart-entry-engine';
import { isSpeedModeEnabled } from '@/utils/speed-mode';
import { terminalDirectEngine } from '@/utils/terminal-direct-engine';
import { sendBotToTerminal } from '@/utils/terminal-bridge';
import { formatDisplayMoney, useDisplayCurrency } from '@/utils/usd-kes-rate';
import { localize } from '@deriv-com/translations';
import DigitCirclesAnalysis from '../terminal/digit-circles-analysis';
import {
    DEFAULT_VOLATILITY_MARKETS,
    downloadXmlFile,
    getAvailableMarkets,
    getVolatilityMarkets,
    TMarketOption,
    TRADE_TYPE_CATALOG,
} from '../terminal/bot-config-xml';
import {
    describeInstantRule,
    evaluateLiveClause,
    generateInstantStrategyXml,
    isLiveOnlyClause,
    TInstantCondition,
    TInstantRuleClause,
} from '../terminal/instant-strategy-builder';
import './strategy-builder.scss';

const INSTANT_STRATEGIES_KEY = 'dbot_terminal_instant_strategies_v1';
const SB_SETTINGS_KEY = 'veldra_strategy_builder_settings_v1';

type TStrategyBuilderProps = {
    handleTabChange?: (tab_index: number) => void;
};

type TVolGroup = 'all' | '1s' | 'plain';

type TInstantStrategyCard = {
    id: string;
    name: string;
    enabled: boolean;
    autoSwitchMarket?: boolean;
    volGroup: TVolGroup;
    symbol: string;
    tradeType: string;
    contractType: string;
    prediction: string;
    stake: string;
    ticks: string;
    martingale: string;
    takeProfit: string;
    stopLoss: string;
    burstRuns: number;
    reanalyzePauseSec: number;
    logicOp?: 'AND' | 'OR';
    conditions: TInstantRuleClause[];
    smartEntry?: TSmartEntryConfig;
};

const makeClause = (
    condition: TInstantCondition = 'last_n_even',
    lookbackCount = 3,
    thresholdDigit = 4
): TInstantRuleClause => ({
    id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    enabled: true,
    condition,
    lookbackCount,
    thresholdDigit,
});

const makeInstantStrategy = (index: number, overrides?: Partial<TInstantStrategyCard>): TInstantStrategyCard => ({
    id: `inst-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: `Strategy ${index}`,
    enabled: true,
    autoSwitchMarket: false,
    volGroup: 'all',
    symbol: index % 2 === 0 ? '1HZ100V' : 'R_100',
    tradeType: index % 2 === 0 ? 'overunder' : 'evenodd',
    contractType: index % 2 === 0 ? 'DIGITOVER' : 'DIGITEVEN',
    prediction: '3',
    stake: '1',
    ticks: '1',
    martingale: '2',
    takeProfit: '10',
    stopLoss: '20',
    burstRuns: 3,
    reanalyzePauseSec: 10,
    logicOp: 'AND',
    conditions: [makeClause(index % 2 === 0 ? 'last_n_gt' : 'last_n_even', 3, 4)],
    ...overrides,
});

const loadSavedInstantStrategies = (): TInstantStrategyCard[] => {
    try {
        const raw = localStorage.getItem(INSTANT_STRATEGIES_KEY);
        if (!raw) return [makeInstantStrategy(1)];
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
        // ignore
    }
    return [makeInstantStrategy(1)];
};

const readBuilderSettings = () => {
    try {
        const raw = localStorage.getItem(SB_SETTINGS_KEY);
        if (!raw) return null;
        return JSON.parse(raw);
    } catch {
        return null;
    }
};

const formatMoney = (value: number, currency = 'USD', signed = false): string => {
    const num = Number(value) || 0;
    const prefix = signed && num > 0 ? '+' : num < 0 ? '-' : '';
    return `${prefix}${Math.abs(num).toFixed(2)} ${currency}`;
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const StrategyBuilder = observer(({ handleTabChange }: TStrategyBuilderProps) => {
    const { run_panel, transactions, client, blockly_store } = useStore();
    const is_online = useNavigatorOnline();
    const { isBalanceHidden } = useBalanceVisibility();
    const { displayCurrency, rate: usdKesRate } = useDisplayCurrency();
    const showMoney = React.useCallback(
        (amount: number | string, base = 'USD', signed = false) =>
            formatDisplayMoney(amount, base, displayCurrency, usdKesRate, signed),
        [displayCurrency, usdKesRate]
    );
    const savedSettings = React.useMemo(() => readBuilderSettings(), []);

    const [conn_status, setConnStatus] = React.useState(connectionStatus$.getValue());
    const [strategies, setStrategies] = React.useState<TInstantStrategyCard[]>(loadSavedInstantStrategies);
    const [active_id, setActiveId] = React.useState<string | null>(null);
    const [queue_mode, setQueueMode] = React.useState(false);
    const [rotate_after_burst, setRotateAfterBurst] = React.useState(
        typeof savedSettings?.rotate_after_burst === 'boolean' ? savedSettings.rotate_after_burst : true
    );
    const [burst_done, setBurstDone] = React.useState(0);
    const [market_options, setMarketOptions] = React.useState<TMarketOption[]>(() => getAvailableMarkets());

    // Real-clock hourly target controls with explicit ON/OFF toggle
    const [hourly_target_enabled, setHourlyTargetEnabled] = React.useState<boolean>(
        typeof savedSettings?.hourly_target_enabled === 'boolean' ? savedSettings.hourly_target_enabled : false
    );
    const [target_per_hour, setTargetPerHour] = React.useState<string>(savedSettings?.target_per_hour ?? '');
    const [window_minutes, setWindowMinutes] = React.useState<string>(savedSettings?.window_minutes ?? '60');
    const [always_run, setAlwaysRun] = React.useState<boolean>(
        typeof savedSettings?.always_run === 'boolean' ? savedSettings.always_run : true
    );
    const [show_bars_card, setShowBarsCard] = React.useState<boolean>(
        typeof savedSettings?.show_bars_card === 'boolean' ? savedSettings.show_bars_card : true
    );
    const [focused_card_id, setFocusedCardId] = React.useState<string | null>(null);
    const [best_market_map, setBestMarketMap] = React.useState<Record<string, TMarketScore>>({});
    const [scanning_card_id, setScanningCardId] = React.useState<string | null>(null);
    const [live_tick, setLiveTick] = React.useState<{ quote: string; lastDigit: number } | null>(null);
    const [waiting_entry_id, setWaitingEntryId] = React.useState<string | null>(null);
    const entry_tracker_ref = React.useRef(createEntryTracker());
    const waiting_entry_ref = React.useRef<string | null>(null);
    const active_digits_ref = React.useRef<number[]>([]);
    waiting_entry_ref.current = waiting_entry_id;

    const clockWin = useRealClockWindow(window_minutes);

    const [window_profit, setWindowProfit] = React.useState(0);
    const [is_window_paused, setIsWindowPaused] = React.useState(false);
    const [pause_reason, setPauseReason] = React.useState('');
    const [is_auto_armed, setIsAutoArmed] = React.useState(false);
    const [is_switching, setIsSwitching] = React.useState(false);
    const [status_note, setStatusNote] = React.useState('');

    const user_wants_running_ref = React.useRef(false);
    const switching_ref = React.useRef(false);
    const window_paused_ref = React.useRef(false);
    const window_profit_ref = React.useRef(0);
    const last_window_key_ref = React.useRef(clockWin.windowKey);
    const processed_ids_ref = React.useRef<Set<string>>(new Set());
    const run_profit_ref = React.useRef(0);
    const strategies_ref = React.useRef(strategies);
    const active_id_ref = React.useRef(active_id);
    const queue_mode_ref = React.useRef(queue_mode);
    const burst_count_ref = React.useRef(0);
    const prev_conn_ref = React.useRef(conn_status);
    const reconnect_resume_ref = React.useRef(false);

    strategies_ref.current = strategies;
    active_id_ref.current = active_id;
    queue_mode_ref.current = queue_mode;

    React.useEffect(() => {
        const sub = connectionStatus$.subscribe(setConnStatus);
        return () => sub.unsubscribe();
    }, []);

    React.useEffect(() => {
        const id = setInterval(() => {
            const live = getAvailableMarkets();
            if (live !== DEFAULT_VOLATILITY_MARKETS && live.length > 0) {
                setMarketOptions(live);
                clearInterval(id);
            }
        }, 2500);
        return () => clearInterval(id);
    }, []);

    React.useEffect(() => {
        try {
            localStorage.setItem(INSTANT_STRATEGIES_KEY, JSON.stringify(strategies.slice(0, 12)));
        } catch {
            // ignore
        }
    }, [strategies]);

    React.useEffect(() => {
        try {
            localStorage.setItem(
                SB_SETTINGS_KEY,
                JSON.stringify({
                    hourly_target_enabled,
                    target_per_hour,
                    window_minutes,
                    always_run,
                    rotate_after_burst,
                    show_bars_card,
                })
            );
        } catch {
            // ignore
        }
    }, [hourly_target_enabled, target_per_hour, window_minutes, always_run, rotate_after_burst, show_bars_card]);

    const vol_markets = React.useMemo(() => getVolatilityMarkets(market_options), [market_options]);
    const getMarketsForGroup = React.useCallback(
        (group: TVolGroup) => {
            if (group === '1s') {
                const list = vol_markets.filter(m => m.symbol.startsWith('1HZ') || /\(1s\)/i.test(m.display_name));
                return list.length > 0 ? list : vol_markets;
            }
            if (group === 'plain') {
                const list = vol_markets.filter(m => m.symbol.startsWith('R_') && !/\(1s\)/i.test(m.display_name));
                return list.length > 0 ? list : vol_markets;
            }
            return vol_markets;
        },
        [vol_markets]
    );

    const buildParams = React.useCallback(
        (card: TInstantStrategyCard) => {
            const list = getMarketsForGroup(card.volGroup);
            const mkt = list.find(m => m.symbol === card.symbol) || list[0] || DEFAULT_VOLATILITY_MARKETS[0];
            const tt = TRADE_TYPE_CATALOG.find(t => t.tradeType === card.tradeType) || TRADE_TYPE_CATALOG[0];
            return {
                name: card.name || 'Instant Strategy',
                market: mkt,
                currency: client.currency || 'USD',
                tradeTypeCategory: tt.category,
                tradeType: tt.tradeType,
                contractType: card.contractType,
                prediction: tt.needsPrediction ? card.prediction : '',
                stake: card.stake,
                duration: card.ticks,
                durationUnit: 't',
                martingale: card.martingale,
                takeProfit: card.takeProfit,
                stopLoss: card.stopLoss,
                conditions: card.conditions,
                logicOp: card.logicOp || 'AND',
                burstRuns: card.burstRuns,
                reanalyzePauseSec: card.reanalyzePauseSec,
            };
        },
        [client.currency, getMarketsForGroup]
    );

    const scanBestForCard = React.useCallback(
        async (card: TInstantStrategyCard, applyToCard = true): Promise<TMarketScore | null> => {
            const list = getMarketsForGroup(card.volGroup);
            if (list.length === 0) return null;
            setScanningCardId(card.id);
            try {
                const ranked = await scanBestMarkets(list, card.contractType, card.prediction, 60);
                const best = ranked[0] || null;
                if (best) {
                    setBestMarketMap(prev => ({ ...prev, [card.id]: best }));
                    if (applyToCard) {
                        setStrategies(prev =>
                            prev.map(s => (s.id === card.id ? { ...s, symbol: best.market.symbol } : s))
                        );
                        setStatusNote(
                            `Best market for "${card.name}": ${best.market.display_name} (${best.edgePct.toFixed(1)}% ${best.edgeLabel})`
                        );
                    }
                }
                return best;
            } finally {
                setScanningCardId(null);
            }
        },
        [getMarketsForGroup]
    );

    const waitForEngineIdle = async (timeoutMs = 5000) => {
        const started = Date.now();
        while (Date.now() - started < timeoutMs) {
            if (
                !api_base.is_stopping &&
                !run_panel.is_running &&
                !run_panel.has_open_contract &&
                !terminalDirectEngine.isRunning() &&
                !terminalDirectEngine.hasOpenContract()
            )
                return true;
            await sleep(150);
        }
        return false;
    };

    const launchCard = React.useCallback(
        async (card: TInstantStrategyCard, reason = 'Launch') => {
            if (!client.is_logged_in) {
                run_panel.showLoginDialog();
                return false;
            }
            const workspace = window.Blockly?.derivWorkspace;
            if (!workspace) {
                botNotification(localize('Strategy engine is still loading. Try again in a moment.'));
                return false;
            }
            let effectiveCard = card;
            if (card.autoSwitchMarket) {
                const best = await scanBestForCard(card, true);
                if (best) {
                    effectiveCard = { ...card, symbol: best.market.symbol };
                }
            }
            const params = buildParams(effectiveCard);
            const xml = generateInstantStrategyXml(params);

            switching_ref.current = true;
            setIsSwitching(true);
            setActiveId(card.id);
            active_id_ref.current = card.id;
            burst_count_ref.current = 0;
            setBurstDone(0);

            try {
                if (terminalDirectEngine.isRunning()) terminalDirectEngine.stop(true, 'Strategy handover');
                if (run_panel.is_running || run_panel.has_open_contract || run_panel.is_paused) {
                    run_panel.onPauseButtonClick?.();
                    api_base.is_stopping = false;
                    run_panel.stopBot();
                }
                if (!(await waitForEngineIdle(2500))) {
                    botNotification(localize('The previous strategy is still active; the new launch was cancelled.'));
                    return false;
                }
                if (!user_wants_running_ref.current) return false;

                api_base.is_stopping = false;
                let res = await load({
                    block_string: xml,
                    file_name: params.name,
                    workspace,
                    from: save_types.LOCAL,
                    drop_event: null,
                    strategy_id: null,
                    showIncompatibleStrategyDialog: false,
                });
                if (res?.error) {
                    await sleep(200);
                    res = await load({
                        block_string: xml,
                        file_name: params.name,
                        workspace,
                        from: save_types.LOCAL,
                        drop_event: null,
                        strategy_id: null,
                        showIncompatibleStrategyDialog: false,
                    });
                }
                if (res?.error) {
                    setStatusNote(`Could not load "${params.name}"`);
                    botNotification(localize('Could not import "{{name}}" — please try again.', { name: params.name }));
                    return false;
                }
                const engine = run_panel?.dbot?.interpreter?.bot?.tradeEngine;
                if (engine) {
                    engine.isPaused = false;
                    engine.lastPurchasedEpoch = null;
                    engine.lastPurchasedSymbol = null;
                }
                if (!isSpeedModeEnabled()) await sleep(120);
                if (!user_wants_running_ref.current) return false;
                setWaitingEntryId(null);
                waiting_entry_ref.current = null;
                setStatusNote(`${reason}: ${params.name} on ${params.market.display_name}`);
                setRunSyncStatus({ active: true, source: 'strategy_builder', label: `${params.name} · ${params.market.symbol}` });
                await run_panel.onRunButtonClick();
                return true;
            } finally {
                switching_ref.current = false;
                setIsSwitching(false);
            }
        },
        [buildParams, client.is_logged_in, run_panel]
    );

    const stopAll = React.useCallback(
        (reason = 'Stopped by user.') => {
            user_wants_running_ref.current = false;
            setIsAutoArmed(false);
            setQueueMode(false);
            queue_mode_ref.current = false;
            setActiveId(null);
            active_id_ref.current = null;
            setWaitingEntryId(null);
            waiting_entry_ref.current = null;
            burst_count_ref.current = 0;
            setBurstDone(0);
            window_paused_ref.current = false;
            setIsWindowPaused(false);
            setPauseReason('');
            setRunSyncStatus({ active: false, source: null, label: '' });
            if (run_panel.is_running || run_panel.has_open_contract || run_panel.is_paused) {
                run_panel.onPauseButtonClick?.();
                api_base.is_stopping = false;
                run_panel.stopBot();
            }
            setStatusNote(reason);
        },
        [run_panel]
    );

    // Sync with global Stop button
    React.useEffect(() => {
        const onStopAll = (reason?: string) => {
            if (user_wants_running_ref.current || active_id_ref.current || waiting_entry_ref.current) {
                user_wants_running_ref.current = false;
                setIsAutoArmed(false);
                setQueueMode(false);
                queue_mode_ref.current = false;
                setActiveId(null);
                active_id_ref.current = null;
                setWaitingEntryId(null);
                waiting_entry_ref.current = null;
                burst_count_ref.current = 0;
                setBurstDone(0);
                window_paused_ref.current = false;
                setIsWindowPaused(false);
                setPauseReason('');
                setStatusNote(reason || 'Stopped.');
            }
        };
        globalObserver.register(RUN_SYNC_EVENTS.STOP_ALL, onStopAll);
        return () => globalObserver.unregister(RUN_SYNC_EVENTS.STOP_ALL, onStopAll);
    }, []);

    const resumeNextWindow = React.useCallback(
        async (reason = 'New clock window') => {
            window_paused_ref.current = false;
            window_profit_ref.current = 0;
            setWindowProfit(0);
            setIsWindowPaused(false);
            setPauseReason('');
            if (!user_wants_running_ref.current) return;
            const resumeAction = getExistingRunnerAction(
                Boolean(run_panel.is_running || run_panel.dbot?.is_bot_running),
                Boolean(run_panel.is_paused || run_panel.dbot?.is_bot_paused)
            );
            if (resumeAction === 'resume') {
                run_panel.onResumeButtonClick?.();
                return;
            }
            if (resumeAction === 'continue') return;

            const message = `${reason}: the original strategy runner is no longer active. It was not restarted.`;
            window_paused_ref.current = true;
            setIsWindowPaused(true);
            setPauseReason(message);
            setStatusNote(message);
            setRunSyncStatus({ active: true, isPaused: true, source: 'strategy_builder', label: 'Paused · Runner unavailable' });
            botNotification(localize(message));
        },
        [run_panel]
    );

    // Real-clock window rollover check
    React.useEffect(() => {
        if (clockWin.windowKey === last_window_key_ref.current) return;
        last_window_key_ref.current = clockWin.windowKey;
        window_profit_ref.current = 0;
        setWindowProfit(0);
        if (window_paused_ref.current && user_wants_running_ref.current && !switching_ref.current) {
            resumeNextWindow(`Clock window ${clockWin.startLabel}–${clockWin.endLabel}`);
        }
    }, [clockWin.windowKey, clockWin.startLabel, clockWin.endLabel, resumeNextWindow]);

    // Auto-resume after reconnect if Always-Run is on
    React.useEffect(() => {
        const prev = prev_conn_ref.current;
        prev_conn_ref.current = conn_status;
        if (prev === CONNECTION_STATUS.OPENED && conn_status !== CONNECTION_STATUS.OPENED) {
            if (user_wants_running_ref.current && always_run) {
                reconnect_resume_ref.current = true;
                setStatusNote('Connection dropped — waiting to auto-resume...');
            }
        } else if (conn_status === CONNECTION_STATUS.OPENED && prev !== CONNECTION_STATUS.OPENED) {
            if (
                reconnect_resume_ref.current &&
                user_wants_running_ref.current &&
                always_run &&
                !switching_ref.current &&
                !window_paused_ref.current
            ) {
                reconnect_resume_ref.current = false;
                setTimeout(() => {
                    if (!user_wants_running_ref.current || window_paused_ref.current) return;
                    const resumeAction = getExistingRunnerAction(
                        Boolean(run_panel.is_running || run_panel.dbot?.is_bot_running),
                        Boolean(run_panel.is_paused || run_panel.dbot?.is_bot_paused)
                    );
                    if (resumeAction === 'resume') {
                        run_panel.onResumeButtonClick?.();
                        return;
                    }
                    if (resumeAction === 'continue') return;

                    const message = 'Connection restored, but the original strategy runner is no longer active. It was not restarted.';
                    setStatusNote(message);
                    setRunSyncStatus({
                        active: true,
                        isPaused: true,
                        source: 'strategy_builder',
                        label: 'Paused · Runner unavailable',
                    });
                    botNotification(localize(message));
                }, 2000);
            }
        }
    }, [always_run, conn_status, run_panel]);

    const armAndRun = async (singleCard?: TInstantStrategyCard) => {
        const enabled = singleCard ? [singleCard] : strategies.filter(s => s.enabled);
        if (enabled.length === 0) {
            botNotification(localize('Enable at least one strategy first.'));
            return;
        }
        user_wants_running_ref.current = true;
        run_profit_ref.current = 0;
        setIsAutoArmed(true);
        setQueueMode(!singleCard && enabled.length > 1);
        queue_mode_ref.current = !singleCard && enabled.length > 1;
        window_paused_ref.current = false;
        setIsWindowPaused(false);
        setPauseReason('');
        run_panel.toggleDrawer(true);
        run_panel.setActiveTabIndex(run_panel_tabs.TRANSACTIONS);

        const first = enabled[0];
        const hasSmart = Boolean(first.smartEntry?.enabled && first.smartEntry.mode !== 'off');
        const hasLiveClause = (first.conditions || []).some(c => c.enabled !== false && isLiveOnlyClause(c.condition));
        if (hasSmart || hasLiveClause) {
            setActiveId(first.id);
            active_id_ref.current = first.id;
            setFocusedCardId(first.id);
            setWaitingEntryId(first.id);
            waiting_entry_ref.current = first.id;
            setStatusNote(`Waiting for entry rule on ${first.name} (${first.symbol})...`);
            setRunSyncStatus({ active: true, source: 'strategy_builder', label: `Waiting Entry · ${first.name}` });
            return;
        }

        await launchCard(first, singleCard ? 'Direct Run' : 'Multi-Strategy');
    };

    // Register global Run/Stop button sync for Strategy Builder tab
    React.useEffect(() => {
        return registerTabRunner(DBOT_TABS.STRATEGY_BUILDER, {
            run: () => armAndRun(),
            stop: () => stopAll('Stopped via Run Panel.'),
            isActive: () => user_wants_running_ref.current || Boolean(waiting_entry_ref.current),
        });
    });

    const currency = client.currency || 'USD';
    const stats = transactions.statistics;
    const total_profit = Number(stats.total_profit) || 0;

    // Track completed trades for real-clock hourly target + burst rotation
    React.useEffect(() => {
        const list = transactions.transactions || [];
        const newlySettled = [];
        for (const trx of list) {
            if (trx.type !== 'contract' || typeof trx.data !== 'object' || !trx.data) continue;
            const c = trx.data;
            if (!c.is_completed) continue;
            const id = String(c.contract_id || c.transaction_ids?.buy || '');
            if (!id || processed_ids_ref.current.has(id)) continue;
            processed_ids_ref.current.add(id);
            newlySettled.push(c);
        }
        if (newlySettled.length === 0) return;

        newlySettled.reverse().forEach(c => {
            const p = Number(c.profit) || 0;
            window_profit_ref.current += p;
            run_profit_ref.current += p;
            burst_count_ref.current += 1;
        });
        setWindowProfit(window_profit_ref.current);
        setBurstDone(burst_count_ref.current);

        if (!user_wants_running_ref.current) return;

        // Enforce active card TP / SL against THIS run's profit (not stale prior-run history)
        const activeCardObj = strategies_ref.current.find(s => s.id === active_id_ref.current);
        const sessionPnl = run_profit_ref.current;
        if (activeCardObj && !queue_mode_ref.current) {
            const cTp = Number(activeCardObj.takeProfit);
            const cSl = Number(activeCardObj.stopLoss);
            if (activeCardObj.takeProfit !== '' && Number.isFinite(cTp) && cTp > 0 && sessionPnl >= cTp) {
                stopAll(`Take Profit reached on ${activeCardObj.name} (${showMoney(sessionPnl, currency, true)}).`);
                emitTradeTargetResult({
                    type: 'tp',
                    profit: sessionPnl,
                    currency,
                    target: cTp,
                    reason: `${activeCardObj.name} hit Take Profit (${showMoney(cTp, currency)})!`,
                    runs: stats.number_of_runs,
                    wins: stats.won_contracts,
                    losses: stats.lost_contracts,
                    onReset: () => run_panel.clearStat(),
                });
                return;
            }
            if (activeCardObj.stopLoss !== '' && Number.isFinite(cSl) && cSl > 0 && sessionPnl <= -cSl) {
                stopAll(`Stop Loss reached on ${activeCardObj.name} (${showMoney(sessionPnl, currency, true)}).`);
                emitTradeTargetResult({
                    type: 'sl',
                    profit: sessionPnl,
                    currency,
                    target: cSl,
                    reason: `${activeCardObj.name} hit Stop Loss (${showMoney(cSl, currency)}).`,
                    runs: stats.number_of_runs,
                    wins: stats.won_contracts,
                    losses: stats.lost_contracts,
                    onReset: () => run_panel.clearStat(),
                });
                return;
            }
        }

        const tph = Number(target_per_hour);
        if (
            !window_paused_ref.current &&
            hourly_target_enabled &&
            target_per_hour !== '' &&
            Number.isFinite(tph) &&
            tph > 0 &&
            window_profit_ref.current >= tph
        ) {
            const winNow = getRealClockWindow(Date.now(), Number(window_minutes) || 60);
            window_paused_ref.current = true;
            setIsWindowPaused(true);
            setPauseReason(
                `Target hit in ${winNow.startLabel}–${winNow.endLabel} window (${showMoney(
                    window_profit_ref.current,
                    currency,
                    true
                )}) — pauses until ${winNow.endLabel}.`
            );
            if ((run_panel.is_running || run_panel.has_open_contract) && !run_panel.is_paused) {
                run_panel.onPauseButtonClick?.();
            }
            setRunSyncStatus({ active: true, source: 'strategy_builder', label: `Paused · Until ${winNow.endLabel}` });
            emitTradeTargetResult({
                type: 'tp',
                profit: window_profit_ref.current,
                currency,
                target: tph,
                reason: `Hourly target hit for ${winNow.startLabel}–${winNow.endLabel}! Resumes at ${winNow.endLabel}.`,
                runs: stats.number_of_runs,
                wins: stats.won_contracts,
                losses: stats.lost_contracts,
            });
            return;
        }

        if (window_paused_ref.current) return;

        // Pause immediately if Even/Odd excluded opposite digits appear during burst
        if (
            activeCardObj?.smartEntry?.enabled &&
            activeCardObj.smartEntry.mode === 'even_odd_smart' &&
            activeCardObj.smartEntry.eoPauseOnOppAppear &&
            shouldPauseEvenOddBurst(active_digits_ref.current, activeCardObj.smartEntry.eoTarget)
        ) {
            if (run_panel.is_running || run_panel.has_open_contract) run_panel.stopBot();
            burst_count_ref.current = 0;
            setBurstDone(0);
            setWaitingEntryId(activeCardObj.id);
            waiting_entry_ref.current = activeCardObj.id;
            setStatusNote(`Paused ${activeCardObj.name}: opposite digits appeared — re-analyzing...`);
            setRunSyncStatus({ active: true, source: 'strategy_builder', label: `Paused · Re-analyzing` });
            return;
        }

        if (queue_mode_ref.current && rotate_after_burst && !switching_ref.current) {
            const enabled = strategies_ref.current.filter(s => s.enabled);
            const curCard = enabled.find(s => s.id === active_id_ref.current) || enabled[0];
            const burstLimit = Math.max(1, curCard?.smartEntry?.mode === 'even_odd_smart' ? curCard.smartEntry.eoMaxBurstRuns || 5 : curCard?.burstRuns || 3);
            if (enabled.length > 1 && burst_count_ref.current >= burstLimit) {
                const curIdx = enabled.findIndex(s => s.id === curCard?.id);
                const nextCard = enabled[(curIdx + 1) % enabled.length];
                const pauseMs = Math.min(30000, Math.max(1000, (curCard?.reanalyzePauseSec || 5) * 1000));
                setStatusNote(
                    `Burst ${burstLimit}× complete on ${curCard.name} — pausing ${Math.round(pauseMs / 1000)}s → ${nextCard.name}`
                );
                if (run_panel.is_running || run_panel.has_open_contract) run_panel.stopBot();
                setTimeout(() => {
                    if (!user_wants_running_ref.current || switching_ref.current || window_paused_ref.current) return;
                    const nextHasSmart = Boolean(nextCard.smartEntry?.enabled && nextCard.smartEntry.mode !== 'off');
                    const nextHasLiveClause = (nextCard.conditions || []).some(
                        c => c.enabled !== false && isLiveOnlyClause(c.condition)
                    );
                    if (nextHasSmart || nextHasLiveClause) {
                        setActiveId(nextCard.id);
                        active_id_ref.current = nextCard.id;
                        setFocusedCardId(nextCard.id);
                        setWaitingEntryId(nextCard.id);
                        waiting_entry_ref.current = nextCard.id;
                        setStatusNote(`Rotated → waiting entry signal on ${nextCard.name}`);
                        setRunSyncStatus({ active: true, source: 'strategy_builder', label: `Waiting Entry · ${nextCard.name}` });
                    } else {
                        launchCard(nextCard, 'Rotate');
                    }
                }, pauseMs);
            }
        }
    }, [
        transactions.transactions,
        transactions.transactions.length,
        currency,
        hourly_target_enabled,
        launchCard,
        rotate_after_burst,
        run_panel,
        showMoney,
        stats.lost_contracts,
        stats.number_of_runs,
        stats.won_contracts,
        stopAll,
        target_per_hour,
        total_profit,
        window_minutes,
    ]);

    const addStrategy = () => {
        if (strategies.length >= 6) {
            botNotification(localize('You can keep up to 6 active strategy cards here.'));
            return;
        }
        setStrategies(prev => [...prev, makeInstantStrategy(prev.length + 1)]);
    };

    const duplicateStrategy = (card: TInstantStrategyCard) => {
        if (strategies.length >= 6) {
            botNotification(localize('Maximum 6 strategy cards reached.'));
            return;
        }
        setStrategies(prev => [
            ...prev,
            {
                ...card,
                id: `inst-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                name: `${card.name} Copy`,
                conditions: card.conditions.map(c => ({ ...c, id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` })),
            },
        ]);
    };

    const updateCard = (id: string, patch: Partial<TInstantStrategyCard>) => {
        setStrategies(prev =>
            prev.map(s => {
                if (s.id !== id) return s;
                const merged = { ...s, ...patch };
                // Keep card's Smart Entry Trigger synced whenever user updates trade params
                if (merged.smartEntry && ('symbol' in patch || 'tradeType' in patch || 'contractType' in patch || 'prediction' in patch)) {
                    merged.smartEntry = syncSmartEntryWithTrade(merged.smartEntry, {
                        symbol: merged.symbol,
                        tradeType: merged.tradeType,
                        contractType: merged.contractType,
                        prediction: merged.prediction,
                    });
                }
                return merged;
            })
        );
    };

    const removeCard = (id: string) => {
        if (strategies.length <= 1) return;
        setStrategies(prev => prev.filter(s => s.id !== id));
    };

    const addCondition = (cardId: string) => {
        setStrategies(prev =>
            prev.map(s =>
                s.id === cardId && s.conditions.length < 4
                    ? { ...s, conditions: [...s.conditions, makeClause('last_n_gt', 1, 4)] }
                    : s
            )
        );
    };

    const updateClause = (cardId: string, clauseId: string, patch: Partial<TInstantRuleClause>) => {
        setStrategies(prev =>
            prev.map(s =>
                s.id === cardId
                    ? { ...s, conditions: s.conditions.map(c => (c.id === clauseId ? { ...c, ...patch } : c)) }
                    : s
            )
        );
    };

    const removeClause = (cardId: string, clauseId: string) => {
        setStrategies(prev =>
            prev.map(s =>
                s.id === cardId && s.conditions.length > 1
                    ? { ...s, conditions: s.conditions.filter(c => c.id !== clauseId) }
                    : s
            )
        );
    };

    const openInBotBuilder = async (card: TInstantStrategyCard) => {
        const params = buildParams(card);
        const xml = generateInstantStrategyXml(params);
        const workspace = window.Blockly?.derivWorkspace;
        if (!workspace) {
            botNotification(localize('Strategy engine is still loading. Try again in a moment.'));
            return;
        }
        if (run_panel.is_running || run_panel.has_open_contract || run_panel.is_paused) {
            run_panel.stopBot();
        }
        if (terminalDirectEngine.isRunning()) terminalDirectEngine.stop(true, 'Bot Builder handover');
        if (!(await waitForEngineIdle(2000))) {
            botNotification(localize('The previous strategy is still active; open in Bot Builder was cancelled.'));
            return;
        }
        api_base.is_stopping = false;
        let res = await load({
            block_string: xml,
            file_name: params.name,
            workspace,
            from: save_types.LOCAL,
            drop_event: null,
            strategy_id: null,
            showIncompatibleStrategyDialog: false,
        });
        if (res?.error) {
            await sleep(200);
            res = await load({
                block_string: xml,
                file_name: params.name,
                workspace,
                from: save_types.LOCAL,
                drop_event: null,
                strategy_id: null,
                showIncompatibleStrategyDialog: false,
            });
        }
        if (!res?.error) {
            handleTabChange?.(DBOT_TABS.BOT_BUILDER);
        } else {
            botNotification(localize('Could not import strategy to Bot Builder.'));
        }
    };

    const pushToTerminal = (card: TInstantStrategyCard) => {
        const params = buildParams(card);
        const xml = generateInstantStrategyXml(params);
        sendBotToTerminal(xml, params.name);
        handleTabChange?.(DBOT_TABS.TERMINAL);
        botNotification(localize('Sent "{{name}}" to Terminal!', { name: params.name }));
    };

    const enabledCount = strategies.filter(s => s.enabled).length;
    const isConnLive = is_online && conn_status === CONNECTION_STATUS.OPENED;
    const targetNum = Number(target_per_hour);
    const hasTarget = hourly_target_enabled && target_per_hour !== '' && Number.isFinite(targetNum) && targetNum > 0;
    const targetPct = hasTarget ? Math.min(100, Math.max(0, (window_profit / targetNum) * 100)) : 0;
    const barsCard =
        strategies.find(s => s.id === (active_id || focused_card_id)) ||
        strategies[0];
    const barsSymbol = barsCard?.symbol || 'R_100';
    const barsBarrier = Number.isFinite(Number(barsCard?.prediction)) ? Number(barsCard?.prediction) : 4;
    const maxClauseLookback = Math.max(
        100,
        ...(barsCard?.conditions || [])
            .filter(c => c.enabled !== false && isLiveOnlyClause(c.condition))
            .map(c => c.lookbackCount || 100)
    );
    const activeStreamSample = Math.max(maxClauseLookback, barsCard?.smartEntry?.sampleWindow || 100);
    const activeStream = useLiveTickStream(barsSymbol, activeStreamSample);
    active_digits_ref.current = activeStream.digits;

    const activeSmartEval = React.useMemo(() => {
        if (!barsCard?.smartEntry?.enabled || barsCard.smartEntry.mode === 'off') return null;
        return evaluateSmartEntry(
            activeStream.digits,
            barsCard.smartEntry,
            entry_tracker_ref.current,
            {
                symbol: barsCard.symbol,
                tradeType: barsCard.tradeType,
                contractType: barsCard.contractType,
                prediction: barsCard.prediction,
            },
            activeStream.prices
        );
    }, [
        activeStream.digits,
        activeStream.prices,
        activeStream.lastUpdatedAt,
        barsCard?.smartEntry,
        barsCard?.symbol,
        barsCard?.tradeType,
        barsCard?.contractType,
        barsCard?.prediction,
    ]);

    // LIVE: Update Differ prediction on running card & live TradeEngine when signal shifts
    React.useEffect(() => {
        if (!barsCard?.smartEntry?.enabled || !['differ_auto', 'differ_wait_rank'].includes(barsCard.smartEntry.mode)) return;
        if (!activeSmartEval || activeSmartEval.tradePrediction === null) return;
        const nextPred = String(activeSmartEval.tradePrediction);
        if (barsCard.prediction !== nextPred) {
            updateCard(barsCard.id, {
                prediction: nextPred,
                contractType: activeSmartEval.contractType || barsCard.contractType,
            });
            const engine = run_panel?.dbot?.interpreter?.bot?.tradeEngine;
            if (engine?.tradeOptions && run_panel.is_running && active_id_ref.current === barsCard.id) {
                engine.tradeOptions.prediction = Number(nextPred);
                if (activeSmartEval.contractType) {
                    engine.activeRecoveryContractType = activeSmartEval.contractType;
                }
            }
        }
    }, [activeSmartEval, barsCard?.id, barsCard?.prediction, barsCard?.contractType, barsCard?.smartEntry, run_panel]);

    // LIVE: Per-tick weak/invalid signal guard — pauses Strategy Builder immediately before extra losses
    React.useEffect(() => {
        if (!run_panel.is_running || run_panel.is_paused || waiting_entry_ref.current || window_paused_ref.current) return;
        const activeCard = strategies_ref.current.find(s => s.id === active_id_ref.current);
        if (!activeCard?.smartEntry?.enabled || activeCard.smartEntry.mode === 'off') return;
        if (barsCard?.id !== activeCard.id) return;
        const check = shouldPauseForWeakSignal(activeStream.digits, activeStream.prices, activeCard.smartEntry, {
            symbol: activeCard.symbol,
            tradeType: activeCard.tradeType,
            contractType: activeCard.contractType,
            prediction: activeCard.prediction,
        });
        if (check.pause) {
            run_panel.onPauseButtonClick?.();
            setWaitingEntryId(activeCard.id);
            waiting_entry_ref.current = activeCard.id;
            setStatusNote(`AUTO-PAUSED (${activeCard.name}): ${check.reason}`);
            setRunSyncStatus({ active: true, isPaused: true, source: 'strategy_builder', label: 'Paused · Signal Weak' });
            botNotification(localize('Paused: {{r}}', { r: check.reason }));
        }
    }, [activeStream.digits, activeStream.prices, activeStream.lastUpdatedAt, barsCard?.id, run_panel]);

    // Auto-launch when waiting card's Smart Entry Trigger OR Entry Logic Bar/% clauses become READY
    React.useEffect(() => {
        if (!waiting_entry_id || !user_wants_running_ref.current || switching_ref.current || window_paused_ref.current) return;
        const targetCard = strategies_ref.current.find(s => s.id === waiting_entry_id);
        if (!targetCard || barsCard?.id !== targetCard.id) return;

        const hasSmart = Boolean(targetCard.smartEntry?.enabled && targetCard.smartEntry.mode !== 'off');
        const liveClauses = (targetCard.conditions || []).filter(c => c.enabled !== false && isLiveOnlyClause(c.condition));

        if (!hasSmart && liveClauses.length === 0) {
            setWaitingEntryId(null);
            return;
        }

        let liveOk = true;
        let liveDigit: number | null = null;
        let liveReason = '';
        if (liveClauses.length > 0) {
            const evals = liveClauses.map(cl => evaluateLiveClause(activeStream.digits, cl));
            liveOk = targetCard.logicOp === 'OR' ? evals.some(e => e.matched) : evals.every(e => e.matched);
            liveDigit = evals.find(e => e.matched && e.digit !== null)?.digit ?? null;
            liveReason = evals.map(e => e.detail).filter(Boolean).join(targetCard.logicOp === 'OR' ? ' OR ' : ' & ');
        }

        const smartOk = hasSmart ? Boolean(activeSmartEval?.ready) : true;
        if (liveOk && smartOk) {
            // Only overwrite card's contract/prediction when an Auto-Differ mode dynamically picks a digit;
            // keep user's exact Over/Under, Even/Odd, stake, TP, SL, and burst settings untouched!
            const isDynamicDiffer =
                hasSmart && ['differ_auto', 'differ_wait_rank'].includes(targetCard.smartEntry!.mode);
            const patchedCard: TInstantStrategyCard = {
                ...targetCard,
                contractType: isDynamicDiffer
                    ? activeSmartEval?.contractType || targetCard.contractType
                    : targetCard.contractType,
                prediction: isDynamicDiffer
                    ? activeSmartEval?.tradePrediction !== null && activeSmartEval?.tradePrediction !== undefined
                        ? String(activeSmartEval.tradePrediction)
                        : targetCard.prediction
                    : targetCard.prediction,
                burstRuns:
                    hasSmart && targetCard.smartEntry?.mode === 'even_odd_smart'
                        ? activeSmartEval?.burstLimit || targetCard.burstRuns
                        : targetCard.burstRuns,
            };
            botNotification(localize('Entry triggered: {{r}}', { r: activeSmartEval?.reason || liveReason || targetCard.name }));
            setWaitingEntryId(null);
            waiting_entry_ref.current = null;
            if (run_panel.is_paused && active_id_ref.current === patchedCard.id) {
                run_panel.onResumeButtonClick?.();
                setRunSyncStatus({ active: true, source: 'strategy_builder', label: `${patchedCard.name} · ${patchedCard.symbol}` });
                return;
            }
            launchCard(patchedCard, 'Entry Signal');
        }
    }, [waiting_entry_id, activeSmartEval, activeStream.digits, activeStream.lastUpdatedAt, barsCard?.id, launchCard]);

    return (
        <div
            className={classNames('sb-page', {
                'sb-page--with-drawer': run_panel.is_drawer_open,
            })}
        >
            {/* Hero Control Header with Live Real-Clock Window */}
            <header className='sb-hero'>
                <div className='sb-hero__brand'>
                    <div className='sb-hero__title-row'>
                        <h1>{localize('Strategy Builder')}</h1>
                        <span className={classNames('sb-pill', isConnLive ? 'is-live' : 'is-warn')}>
                            <i />
                            {isConnLive ? 'CONNECTED' : !is_online ? 'OFFLINE' : 'RECONNECTING'}
                        </span>
                    </div>
                    <p>{localize('Build rule-based Volatility bots visually, run bursts across strategies, and pace profits against the real clock.')}</p>
                </div>

                <div className='sb-clock-card'>
                    <div className='sb-clock-card__top'>
                        <span className='sb-clock-card__label'>{localize('LIVE CLOCK')}</span>
                        <strong className='sb-clock-card__now'>{clockWin.nowLabel}</strong>
                    </div>
                    <div className='sb-clock-card__mid'>
                        <span>
                            {localize('Window')}: <b>{clockWin.startLabel} – {clockWin.endLabel}</b>
                        </span>
                        <span className='sb-clock-card__rem'>
                            {localize('Resets in')} <b>{formatCountdown(clockWin.remainingSec)}</b>
                        </span>
                    </div>
                    <div className='sb-progress'>
                        <i style={{ width: `${clockWin.progressPct}%` }} />
                    </div>
                </div>

                <div className='sb-acct-pill'>
                    <span>{client.is_logged_in ? `${client.is_virtual ? 'DEMO' : 'REAL'} · ${client.loginid}` : localize('Not logged in')}</span>
                    <strong>
                        {client.is_logged_in
                            ? isBalanceHidden
                                ? `${MASKED_BALANCE} ${displayCurrency}`
                                : showMoney(client.balance, currency)
                            : '—'}
                    </strong>
                    <small className={classNames({ 'is-pos': total_profit > 0, 'is-neg': total_profit < 0 })}>
                        {localize('Session P/L')}: {showMoney(total_profit, currency, true)}
                    </small>
                </div>
            </header>

            {/* Shared Execution & Real-Clock Target Bar */}
            <section className='sb-toolbar'>
                <div className='sb-toolbar__group'>
                    {!is_auto_armed && !run_panel.is_stop_button_visible ? (
                        <button
                            type='button'
                            className='sb-btn sb-btn--primary'
                            disabled={enabledCount === 0 || blockly_store.is_loading}
                            onClick={() => armAndRun()}
                        >
                            {localize('Run Active')} ({enabledCount})
                        </button>
                    ) : (
                        <button type='button' className='sb-btn sb-btn--danger' onClick={() => stopAll()}>
                            {localize('Stop All')}
                        </button>
                    )}
                    <button type='button' className='sb-btn sb-btn--glass' onClick={addStrategy}>
                        + {localize('New Strategy')}
                    </button>
                    <label className='sb-switch'>
                        <input
                            type='checkbox'
                            checked={rotate_after_burst}
                            onChange={e => setRotateAfterBurst(e.target.checked)}
                        />
                        <span className='sb-switch__track' />
                        <span>{localize('Rotate bursts')}</span>
                    </label>
                    <label className='sb-switch'>
                        <input type='checkbox' checked={always_run} onChange={e => setAlwaysRun(e.target.checked)} />
                        <span className='sb-switch__track' />
                        <span>{localize('Always-Run')}</span>
                    </label>
                </div>

                <div className='sb-toolbar__targets'>
                    <label className='sb-switch'>
                        <input
                            type='checkbox'
                            checked={hourly_target_enabled}
                            onChange={e => setHourlyTargetEnabled(e.target.checked)}
                        />
                        <span className='sb-switch__track' />
                        <span>{localize('Hourly Targets')}</span>
                    </label>
                    <label className={classNames('sb-mini-field', { 'is-disabled': !hourly_target_enabled })}>
                        <span>{localize('Target / Window')} ({currency})</span>
                        <input
                            type='number'
                            min='0'
                            step='0.01'
                            placeholder='Optional'
                            value={target_per_hour}
                            onChange={e => {
                                const v = e.target.value;
                                setTargetPerHour(v);
                                if (v !== '' && Number(v) > 0) setHourlyTargetEnabled(true);
                            }}
                        />
                    </label>
                    <label className={classNames('sb-mini-field', { 'is-disabled': !hourly_target_enabled })}>
                        <span>{localize('Window (min)')}</span>
                        <input
                            type='number'
                            min='1'
                            max='1440'
                            step='1'
                            disabled={!hourly_target_enabled}
                            value={window_minutes}
                            onChange={e => setWindowMinutes(e.target.value)}
                        />
                    </label>
                    <button
                        type='button'
                        className='sb-btn sb-btn--glass sb-btn--sm'
                        onClick={() => setShowBarsCard(prev => !prev)}
                    >
                        {show_bars_card ? localize('Hide Circles & Bars') : localize('Show Circles & Bars')}
                    </button>
                    {hasTarget && (
                        <div className='sb-target-meter'>
                            <div className='sb-target-meter__head'>
                                <span>{clockWin.startLabel}–{clockWin.endLabel}</span>
                                <strong className={classNames({ 'is-pos': window_profit > 0, 'is-neg': window_profit < 0 })}>
                                    {showMoney(window_profit, currency, true)} / {showMoney(targetNum, currency)}
                                </strong>
                            </div>
                            <div className='sb-progress sb-progress--profit'>
                                <i style={{ width: `${targetPct}%` }} />
                            </div>
                        </div>
                    )}
                </div>
            </section>

            {/* Live Circles, Frequency & Digits Distribution Bars Panel (synced to focused strategy) */}
            {show_bars_card && (
                <section className='sb-analysis-panel'>
                    <div className='sb-analysis-panel__head'>
                        <div className='sb-analysis-panel__meta'>
                            <strong>{barsCard?.name || barsSymbol}</strong>
                            <span className='sb-analysis-panel__sym'>{barsSymbol}</span>
                            {live_tick && (
                                <>
                                    <span className='sb-live-price'>
                                        {localize('Price')}: <b>{live_tick.quote}</b>
                                    </span>
                                    <span className='sb-live-digit'>
                                        {localize('Last Digit')}: <b>{live_tick.lastDigit}</b>
                                    </span>
                                </>
                            )}
                        </div>
                        {strategies.length > 1 && (
                            <div className='sb-segmented sb-segmented--xs'>
                                {strategies.map(st => (
                                    <button
                                        key={st.id}
                                        type='button'
                                        className={classNames({ active: st.id === barsCard?.id })}
                                        onClick={() => setFocusedCardId(st.id)}
                                    >
                                        {st.name}
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                    <DigitCirclesAnalysis
                        symbol={barsSymbol}
                        selectedPrediction={barsCard?.prediction}
                        tradeType={barsCard?.tradeType}
                        contractType={barsCard?.contractType}
                        onTickUpdate={setLiveTick}
                        onSelectDigit={d => {
                            if (barsCard) {
                                updateCard(barsCard.id, { prediction: String(d) });
                                botNotification(localize('{{name}} prediction set to {{d}}', { name: barsCard.name, d }));
                            }
                        }}
                    />
                </section>
            )}

            {/* Real-Clock Window Pause Banner */}
            {is_window_paused && (
                <section className='sb-pause-banner'>
                    <div>
                        <span className='sb-pause-badge'>{localize('WINDOW TARGET HIT')}</span>
                        <strong>{pause_reason}</strong>
                        <small>
                            {localize('Next real-clock window starts at')} <b>{clockWin.endLabel}:00</b> ({formatCountdown(clockWin.remainingSec)})
                        </small>
                    </div>
                    <div className='sb-pause-banner__actions'>
                        <button type='button' className='sb-btn sb-btn--primary' onClick={() => resumeNextWindow('Manual Resume')}>
                            {localize('Resume Now')}
                        </button>
                        <button type='button' className='sb-btn sb-btn--danger' onClick={() => stopAll('Stopped during window pause.')}>
                            {localize('Stop')}
                        </button>
                    </div>
                </section>
            )}

            {status_note && <div className='sb-status-note'>{status_note}</div>}

            {/* Strategy Cards Grid */}
            <div className='sb-grid'>
                {strategies.map(card => {
                    const cardMarkets = getMarketsForGroup(card.volGroup);
                    const cardMarket = cardMarkets.find(m => m.symbol === card.symbol) || cardMarkets[0] || DEFAULT_VOLATILITY_MARKETS[0];
                    const ttItem = TRADE_TYPE_CATALOG.find(t => t.tradeType === card.tradeType) || TRADE_TYPE_CATALOG[0];
                    const params = buildParams(card);
                    const isCardRunning = active_id === card.id && (is_auto_armed || run_panel.is_running || is_switching);
                    const ruleSummary = describeInstantRule(params);

                    return (
                        <article
                            key={card.id}
                            className={classNames('sb-card', {
                                'sb-card--enabled': card.enabled,
                                'sb-card--running': isCardRunning,
                            })}
                        >
                            {/* Card Header */}
                            <div className='sb-card__head'>
                                <label className='sb-switch sb-switch--compact'>
                                    <input
                                        type='checkbox'
                                        checked={card.enabled}
                                        onChange={e => updateCard(card.id, { enabled: e.target.checked })}
                                    />
                                    <span className='sb-switch__track' />
                                </label>
                                <input
                                    className='sb-card__name'
                                    value={card.name}
                                    onChange={e => updateCard(card.id, { name: e.target.value })}
                                    aria-label={localize('Strategy name')}
                                />
                                {isCardRunning && (
                                    <span className='sb-live-chip'>
                                        <i />{' '}
                                        {waiting_entry_id === card.id
                                            ? localize('WAITING ENTRY')
                                            : `BURST ${Math.min(burst_done, card.burstRuns)}/${card.burstRuns}`}
                                    </span>
                                )}
                                <div className='sb-card__head-actions'>
                                    <button
                                        type='button'
                                        className='sb-icon-btn'
                                        title={localize('Duplicate strategy')}
                                        onClick={() => duplicateStrategy(card)}
                                    >
                                        ⧉
                                    </button>
                                    {strategies.length > 1 && (
                                        <button
                                            type='button'
                                            className='sb-icon-btn sb-icon-btn--del'
                                            title={localize('Remove strategy')}
                                            onClick={() => removeCard(card.id)}
                                        >
                                            ×
                                        </button>
                                    )}
                                </div>
                            </div>

                            {/* Market Selector: Single Market vs Auto-Switch Best Market */}
                            <div className='sb-market-row' onClick={() => setFocusedCardId(card.id)}>
                                <div className='sb-segmented'>
                                    {(['all', '1s', 'plain'] as TVolGroup[]).map(g => (
                                        <button
                                            key={g}
                                            type='button'
                                            className={classNames({ active: card.volGroup === g })}
                                            onClick={() => {
                                                const list = getMarketsForGroup(g);
                                                updateCard(card.id, {
                                                    volGroup: g,
                                                    symbol: list[0]?.symbol || card.symbol,
                                                });
                                            }}
                                        >
                                            {g === '1s' ? '1s' : g === 'plain' ? 'Plain' : 'All Vols'}
                                        </button>
                                    ))}
                                </div>
                                <select
                                    className='sb-select sb-select--grow'
                                    value={cardMarket.symbol}
                                    onChange={e => updateCard(card.id, { symbol: e.target.value })}
                                    disabled={Boolean(card.autoSwitchMarket)}
                                >
                                    {cardMarkets.map(m => (
                                        <option key={m.symbol} value={m.symbol}>
                                            {m.display_name} ({m.symbol})
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div className='sb-market-mode'>
                                <label className='sb-switch sb-switch--compact'>
                                    <input
                                        type='checkbox'
                                        checked={Boolean(card.autoSwitchMarket)}
                                        onChange={e => {
                                            const checked = e.target.checked;
                                            updateCard(card.id, { autoSwitchMarket: checked });
                                            if (checked) scanBestForCard({ ...card, autoSwitchMarket: true }, true);
                                        }}
                                    />
                                    <span className='sb-switch__track' />
                                    <span>
                                        {card.autoSwitchMarket
                                            ? localize('Auto-Switch Best Market')
                                            : localize('Single Market')}
                                    </span>
                                </label>
                                <button
                                    type='button'
                                    className='sb-text-btn'
                                    disabled={scanning_card_id === card.id}
                                    onClick={() => scanBestForCard(card, true)}
                                >
                                    {scanning_card_id === card.id
                                        ? localize('Scanning...')
                                        : localize('Scan Best')}
                                </button>
                                {best_market_map[card.id] && (
                                    <span className='sb-best-badge'>
                                        {best_market_map[card.id].market.symbol} ·{' '}
                                        {best_market_map[card.id].edgePct.toFixed(1)}%{' '}
                                        {best_market_map[card.id].edgeLabel}
                                    </span>
                                )}
                            </div>

                            {/* Entry Logic Builder */}
                            <div className='sb-logic-box'>
                                <div className='sb-logic-box__head'>
                                    <span>{localize('ENTRY LOGIC')}</span>
                                    <div className='sb-logic-box__tools'>
                                        {card.conditions.length > 1 && (
                                            <div className='sb-segmented sb-segmented--xs'>
                                                {(['AND', 'OR'] as const).map(op => (
                                                    <button
                                                        key={op}
                                                        type='button'
                                                        className={classNames({ active: (card.logicOp || 'AND') === op })}
                                                        onClick={() => updateCard(card.id, { logicOp: op })}
                                                    >
                                                        {op}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                        {card.conditions.length < 4 && (
                                            <button type='button' className='sb-text-btn' onClick={() => addCondition(card.id)}>
                                                + {localize('Add condition')}
                                            </button>
                                        )}
                                    </div>
                                </div>
                                {card.conditions.map((cl, idx) => {
                                    const isBarClause = cl.condition.startsWith('bar_');
                                    const isPctClause = cl.condition.startsWith('pct_');
                                    const needsCount =
                                        isBarClause ||
                                        isPctClause ||
                                        [
                                            'last_n_even',
                                            'last_n_odd',
                                            'last_n_gt',
                                            'last_n_gte',
                                            'last_n_lt',
                                            'last_n_lte',
                                            'last_n_eq',
                                            'last_n_neq',
                                        ].includes(cl.condition);
                                    const needsThreshold = [
                                        'last_n_gt',
                                        'last_n_gte',
                                        'last_n_lt',
                                        'last_n_lte',
                                        'last_n_eq',
                                        'last_n_neq',
                                        'pct_gt',
                                        'pct_lt',
                                        'pct_eq',
                                    ].includes(cl.condition);
                                    const lookbackOptions = isBarClause || isPctClause ? [10, 15, 20, 25, 50, 100, 250, 500] : [1, 2, 3, 4, 5, 6];
                                    const isClauseEnabled = cl.enabled !== false;
                                    const joinerLabel = card.logicOp === 'OR' ? 'OR' : 'AND';
                                    return (
                                        <div
                                            key={cl.id}
                                            className={classNames('sb-clause', { 'is-muted': !isClauseEnabled })}
                                        >
                                            <input
                                                type='checkbox'
                                                className='sb-clause__check'
                                                checked={isClauseEnabled}
                                                onChange={e =>
                                                    updateClause(card.id, cl.id, { enabled: e.target.checked })
                                                }
                                                title={localize('Enable / disable this condition')}
                                            />
                                            <span className={classNames('sb-kw', { 'is-and': idx > 0 })}>
                                                {idx === 0 ? 'IF' : joinerLabel}
                                            </span>
                                            {needsCount && (
                                                <>
                                                    <span className='sb-word'>last</span>
                                                    <select
                                                        value={lookbackOptions.includes(cl.lookbackCount) ? cl.lookbackCount : lookbackOptions[0]}
                                                        onChange={e =>
                                                            updateClause(card.id, cl.id, { lookbackCount: Number(e.target.value) })
                                                        }
                                                    >
                                                        {lookbackOptions.map(n => (
                                                            <option key={n} value={n}>
                                                                {n} {n === 1 ? 'digit' : 'digits'}
                                                            </option>
                                                        ))}
                                                    </select>
                                                </>
                                            )}
                                            <select
                                                value={cl.condition}
                                                onChange={e => {
                                                    const nextCond = e.target.value as TInstantCondition;
                                                    const patch: Partial<TInstantRuleClause> = { condition: nextCond };
                                                    if (nextCond.startsWith('bar_')) {
                                                        if ((cl.lookbackCount || 0) < 15) patch.lookbackCount = 100;
                                                        if (cl.pctValue === undefined) {
                                                            patch.pctOperator = nextCond.includes('least') ? 'lte' : 'gte';
                                                            patch.pctValue = nextCond.includes('least') ? 10 : 12;
                                                        }
                                                    } else if (nextCond.startsWith('pct_')) {
                                                        if ((cl.lookbackCount || 0) < 10) patch.lookbackCount = 15;
                                                        if (cl.pctValue === undefined) {
                                                            patch.pctOperator = 'gte';
                                                            patch.pctValue = nextCond === 'pct_eq' ? 10 : 60;
                                                        }
                                                    }
                                                    updateClause(card.id, cl.id, patch);
                                                }}
                                            >
                                                <optgroup label='Digits'>
                                                    <option value='last_n_even'>all EVEN</option>
                                                    <option value='last_n_odd'>all ODD</option>
                                                    <option value='last_n_gt'>greater than (&gt;)</option>
                                                    <option value='last_n_gte'>at least (≥)</option>
                                                    <option value='last_n_lt'>less than (&lt;)</option>
                                                    <option value='last_n_lte'>at most (≤)</option>
                                                    <option value='last_n_eq'>equal to (=)</option>
                                                    <option value='last_n_neq'>not equal (≠)</option>
                                                </optgroup>
                                                <optgroup label='Bars (Live Digit Rank)'>
                                                    <option value='bar_most'>Most Appearing bar (Green)</option>
                                                    <option value='bar_second'>2nd Highest bar (Blue)</option>
                                                    <option value='bar_third'>3rd Most Appearing bar (Yellow)</option>
                                                    <option value='bar_second_least'>2nd Least bar</option>
                                                    <option value='bar_least'>Least Appearing bar (Red)</option>
                                                </optgroup>
                                                <optgroup label='Percentage % (Last N Digits)'>
                                                    <option value='pct_even'>EVEN %</option>
                                                    <option value='pct_odd'>ODD %</option>
                                                    <option value='pct_gt'>Digits &gt; threshold %</option>
                                                    <option value='pct_lt'>Digits &lt; threshold %</option>
                                                    <option value='pct_eq'>Exact digit %</option>
                                                </optgroup>
                                                <optgroup label='Direction / Instant'>
                                                    <option value='dir_rise'>market RISING</option>
                                                    <option value='dir_fall'>market FALLING</option>
                                                    <option value='instant'>every tick</option>
                                                </optgroup>
                                            </select>
                                            {needsThreshold && (
                                                <select
                                                    value={cl.thresholdDigit}
                                                    onChange={e =>
                                                        updateClause(card.id, cl.id, { thresholdDigit: Number(e.target.value) })
                                                    }
                                                >
                                                    {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => (
                                                        <option key={d} value={d}>
                                                            {d}
                                                        </option>
                                                    ))}
                                                </select>
                                            )}
                                            {(isBarClause || isPctClause) && (
                                                <>
                                                    <select
                                                        value={cl.pctOperator || (isBarClause && cl.condition.includes('least') ? 'lte' : 'gte')}
                                                        onChange={e =>
                                                            updateClause(card.id, cl.id, {
                                                                pctOperator: e.target.value as 'gte' | 'lte',
                                                            })
                                                        }
                                                    >
                                                        <option value='gte'>≥</option>
                                                        <option value='lte'>≤</option>
                                                    </select>
                                                    <input
                                                        type='number'
                                                        min='0'
                                                        max='100'
                                                        step='0.5'
                                                        className='sb-pct-input'
                                                        value={cl.pctValue ?? (isBarClause && cl.condition.includes('least') ? 10 : isBarClause ? 12 : 60)}
                                                        onChange={e =>
                                                            updateClause(card.id, cl.id, {
                                                                pctValue: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                                                            })
                                                        }
                                                        aria-label={localize('Percentage')}
                                                    />
                                                    <span className='sb-word'>%</span>
                                                </>
                                            )}
                                            {card.conditions.length > 1 && (
                                                <button
                                                    type='button'
                                                    className='sb-icon-btn sb-icon-btn--del sb-icon-btn--xs'
                                                    onClick={() => removeClause(card.id, cl.id)}
                                                >
                                                    ×
                                                </button>
                                            )}
                                        </div>
                                    );
                                })}

                                {/* Action Row (Dynamic Prediction only for Over/Under & Matches/Differs!) */}
                                <div className='sb-action-row'>
                                    <span className='sb-kw is-then'>THEN</span>
                                    <select
                                        value={card.tradeType}
                                        onChange={e => {
                                            const next = TRADE_TYPE_CATALOG.find(t => t.tradeType === e.target.value);
                                            if (next) {
                                                updateCard(card.id, {
                                                    tradeType: next.tradeType,
                                                    contractType: next.contracts.find(c => c.value !== 'both')?.value || next.contracts[0].value,
                                                });
                                            }
                                        }}
                                    >
                                        {TRADE_TYPE_CATALOG.filter(t =>
                                            ['evenodd', 'overunder', 'matchesdiffers', 'callput'].includes(t.tradeType)
                                        ).map(t => (
                                            <option key={t.tradeType} value={t.tradeType}>
                                                {t.label}
                                            </option>
                                        ))}
                                    </select>
                                    <select
                                        value={card.contractType}
                                        onChange={e => updateCard(card.id, { contractType: e.target.value })}
                                    >
                                        {ttItem.contracts
                                            .filter(c => c.value !== 'both')
                                            .map(c => (
                                                <option key={c.value} value={c.value}>
                                                    {c.label}
                                                </option>
                                            ))}
                                    </select>
                                    {ttItem.needsPrediction && (
                                        <select
                                            value={card.prediction}
                                            onChange={e => updateCard(card.id, { prediction: e.target.value })}
                                        >
                                            {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => (
                                                <option key={d} value={String(d)}>
                                                    Pred {d}
                                                </option>
                                            ))}
                                        </select>
                                    )}
                                </div>

                                <div className='sb-rule-preview'>{ruleSummary}</div>
                            </div>

                            {/* Risk & Execution Grid */}
                            <div className='sb-param-grid'>
                                <label className='sb-field'>
                                    <span>{localize('Stake')}</span>
                                    <input type='number' min='0.35' step='0.01' value={card.stake} onChange={e => updateCard(card.id, { stake: e.target.value })} />
                                </label>
                                <label className='sb-field'>
                                    <span>{localize('Ticks')}</span>
                                    <input type='number' min='1' max='10' value={card.ticks} onChange={e => updateCard(card.id, { ticks: e.target.value })} />
                                </label>
                                <label className='sb-field'>
                                    <span>{localize('Martingale')}</span>
                                    <input type='number' min='1' step='0.05' value={card.martingale} onChange={e => updateCard(card.id, { martingale: e.target.value })} />
                                </label>
                                <label className='sb-field'>
                                    <span>{localize('TP')}</span>
                                    <input type='number' min='0' step='0.01' value={card.takeProfit} onChange={e => updateCard(card.id, { takeProfit: e.target.value })} />
                                </label>
                                <label className='sb-field'>
                                    <span>{localize('SL')}</span>
                                    <input type='number' min='0' step='0.01' value={card.stopLoss} onChange={e => updateCard(card.id, { stopLoss: e.target.value })} />
                                </label>
                                <label className='sb-field'>
                                    <span>{localize('Burst ×')}</span>
                                    <input type='number' min='1' max='25' value={card.burstRuns} onChange={e => updateCard(card.id, { burstRuns: Math.max(1, Number(e.target.value) || 1) })} />
                                </label>
                                <label className='sb-field'>
                                    <span>{localize('Pause (s)')}</span>
                                    <input type='number' min='1' max='60' value={card.reanalyzePauseSec} onChange={e => updateCard(card.id, { reanalyzePauseSec: Math.max(1, Number(e.target.value) || 1) })} />
                                </label>
                            </div>

                            {/* Smart Entry Trigger (Synced two-way with strategy card parameters) */}
                            <SmartEntryPanel
                                value={syncSmartEntryWithTrade(card.smartEntry || { ...DEFAULT_SMART_ENTRY }, {
                                    symbol: card.symbol,
                                    tradeType: card.tradeType,
                                    contractType: card.contractType,
                                    prediction: card.prediction,
                                })}
                                onChange={nextCfg => {
                                    setFocusedCardId(card.id);
                                    updateCard(card.id, { smartEntry: nextCfg });
                                }}
                                syncedTrade={{
                                    symbol: card.symbol,
                                    tradeType: card.tradeType,
                                    contractType: card.contractType,
                                    prediction: card.prediction,
                                }}
                                onSyncTradePatch={p => {
                                    const tradePatch: Partial<TInstantStrategyCard> = {};
                                    if (p.contractType) tradePatch.contractType = p.contractType;
                                    if (p.prediction !== undefined) tradePatch.prediction = p.prediction;
                                    updateCard(card.id, tradePatch);
                                }}
                                evaluation={barsCard?.id === card.id ? activeSmartEval : null}
                                title={localize('Smart Entry Trigger (Optional)')}
                                compact
                            />

                            {/* Card Actions */}
                            <div className='sb-card__foot'>
                                <button
                                    type='button'
                                    className='sb-btn sb-btn--primary sb-btn--sm'
                                    disabled={blockly_store.is_loading}
                                    onClick={() => armAndRun(card)}
                                >
                                    {isCardRunning ? localize('Restart') : localize('Run Now')}
                                </button>
                                <button type='button' className='sb-btn sb-btn--glass sb-btn--sm' onClick={() => pushToTerminal(card)}>
                                    {localize('Terminal')}
                                </button>
                                <button type='button' className='sb-btn sb-btn--glass sb-btn--sm' onClick={() => openInBotBuilder(card)}>
                                    {localize('Bot Builder')}
                                </button>
                                <button
                                    type='button'
                                    className='sb-btn sb-btn--glass sb-btn--sm'
                                    onClick={() => {
                                        const xml = generateInstantStrategyXml(params);
                                        downloadXmlFile(xml, params.name);
                                    }}
                                >
                                    .xml
                                </button>
                            </div>
                        </article>
                    );
                })}
            </div>
        </div>
    );
});

export default StrategyBuilder;
