// @ts-nocheck — integrates with existing vendored MobX stores
import React from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { botNotification } from '@/components/bot-notification/bot-notification';
import SmartEntryPanel from '@/components/smart-entry-panel';
import { emitTradeTargetResult } from '@/components/trade-target-modal';
import { DBOT_TABS } from '@/constants/bot-contents';
import { MASKED_BALANCE, useBalanceVisibility } from '@/utils/balance-visibility';
import { scanBestMarkets, TMarketScore } from '@/utils/best-market-scanner';
import { formatCountdown, getRealClockWindow, useRealClockWindow } from '@/utils/clock-window';
import { getExistingRunnerAction } from '@/utils/runner-recovery';
import { useLiveTickStream } from '@/utils/live-tick-stream';
import { registerTabRunner, RUN_SYNC_EVENTS, setRunSyncStatus } from '@/utils/run-sync';
import {
    createEntryTracker,
    evaluateSmartEntry,
    loadSmartEntryConfig,
    saveSmartEntryConfig,
    shouldPauseEvenOddBurst,
    shouldPauseForWeakSignal,
    SMART_ENTRY_STORAGE_KEYS,
    syncSmartEntryWithTrade,
    TSmartEntryConfig,
} from '@/utils/smart-entry-engine';
import { isSpeedModeEnabled } from '@/utils/speed-mode';
import { terminalDirectEngine } from '@/utils/terminal-direct-engine';
import { validateTerminalStake } from '@/utils/terminal-direct-risk';
import { formatDisplayMoney, useDisplayCurrency } from '@/utils/usd-kes-rate';
import { contract_stages } from '@/constants/contract-stage';
import { run_panel as run_panel_tabs } from '@/constants/run-panel';
import { api_base, MessageTypes, observer as globalObserver } from '@/external/bot-skeleton';
import { save_types } from '@/external/bot-skeleton/constants';
import { load } from '@/external/bot-skeleton/scratch/utils';
import {
    CONNECTION_STATUS,
    connectionStatus$,
} from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import useNavigatorOnline from '@/hooks/useNavigatorOnline';
import { useStore } from '@/hooks/useStore';
import {
    consumePendingTerminalImport,
    TERMINAL_IMPORT_EVENT,
    TTerminalBridgePayload,
} from '@/utils/terminal-bridge';
import { localize } from '@deriv-com/translations';
import {
    applyBotConfigToXml,
    DEFAULT_VOLATILITY_MARKETS,
    downloadXmlFile,
    getAvailableMarkets,
    getVolatilityMarkets,
    parseBotConfig,
    TBotConfigValues,
    TMarketOption,
    TParsedBotConfig,
    TRADE_TYPE_CATALOG,
} from './bot-config-xml';
import DigitCirclesAnalysis from './digit-circles-analysis';
import {
    describeInstantRule,
    generateInstantStrategyXml,
    TInstantCondition,
    TInstantRuleClause,
} from './instant-strategy-builder';
import './terminal.scss';

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_VISIBLE_LOGS = 100;
const MAX_VISIBLE_TRADES = 100;
const PRESETS_STORAGE_KEY = 'dbot_terminal_saved_strategies_v1';
const INSTANT_STRATEGIES_KEY = 'dbot_terminal_instant_strategies_v1';
const TERMINAL_SETTINGS_KEY = 'veldra_terminal_settings_v1';
const TERMINAL_XML_MAX_CHARS = 1_500_000;

const readTerminalSettings = () => {
    try {
        const raw = localStorage.getItem(TERMINAL_SETTINGS_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
};

type TTerminalProps = {
    handleTabChange?: (tab_index: number) => void;
};

type TViewTab = 'runner' | 'instant' | 'circles';
type TFeedTab = 'feed' | 'trades' | 'errors';
type TAlternateTrigger = 'every_trade' | 'on_loss' | 'after_2_losses';
type TVolGroup = 'all' | '1s' | 'plain';

type TInstantStrategyCard = {
    id: string;
    name: string;
    enabled: boolean;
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
    conditions: TInstantRuleClause[];
};

type TSavedPreset = {
    id: string;
    name: string;
    xml: string;
    config: TBotConfigValues;
    scanAllVolatilities: boolean;
    alternateMarkets: boolean;
    alternateTrigger: TAlternateTrigger;
    targetPerHour: string;
    windowMinutes?: string;
    targetPerMin: string;
    maxConsecutiveLosses: string;
    cooldownSec: string;
    alwaysRun: boolean;
    savedAt: number;
};

type TTimedTrade = { ts: number; profit: number; won: boolean };

const makeClause = (
    condition: TInstantCondition = 'last_n_even',
    lookbackCount = 3,
    thresholdDigit = 4
): TInstantRuleClause => ({
    id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    condition,
    lookbackCount,
    thresholdDigit,
});

const makeInstantStrategy = (index: number, overrides?: Partial<TInstantStrategyCard>): TInstantStrategyCard => ({
    id: `inst-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: `Strategy ${index}`,
    enabled: true,
    volGroup: 'all',
    symbol: index % 2 === 0 ? '1HZ100V' : 'R_100',
    tradeType: index % 2 === 0 ? 'overunder' : 'evenodd',
    contractType: index % 2 === 0 ? 'DIGITOVER' : 'DIGITEVEN',
    prediction: '3',
    stake: '',
    ticks: '1',
    martingale: '',
    takeProfit: '',
    stopLoss: '',
    burstRuns: 3,
    reanalyzePauseSec: 10,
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

const STAGE_LABELS: Record<number, { label: string; tone: string }> = {
    [contract_stages.NOT_RUNNING]: { label: 'IDLE', tone: 'idle' },
    [contract_stages.STARTING]: { label: 'STARTING', tone: 'active' },
    [contract_stages.RUNNING]: { label: 'RUNNING', tone: 'active' },
    [contract_stages.PURCHASE_SENT]: { label: 'ORDER SENT', tone: 'active' },
    [contract_stages.PURCHASE_RECEIVED]: { label: 'OPEN TRADE', tone: 'live' },
    [contract_stages.IS_STOPPING]: { label: 'STOPPING', tone: 'warn' },
    [contract_stages.CONTRACT_CLOSED]: { label: 'SETTLED', tone: 'idle' },
};

const formatDuration = (seconds: number): string => {
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    return [hrs, mins, secs].map(v => String(v).padStart(2, '0')).join(':');
};

const formatMoney = (value: number, currency = 'USD', signed = false): string => {
    const num = Number(value) || 0;
    const prefix = signed && num > 0 ? '+' : num < 0 ? '-' : '';
    return `${prefix}${Math.abs(num).toFixed(2)} ${currency}`;
};

const formatMessageText = (msg: unknown, extra?: { profit?: number; currency?: string }): string => {
    if (msg instanceof Error) return msg.message || 'Unknown error';
    if (typeof msg === 'string') {
        if (extra && typeof extra.profit === 'number') {
            const sign = extra.profit > 0 ? '+' : '';
            return `${msg} (${sign}${extra.profit.toFixed(2)} ${extra.currency || ''})`.trim();
        }
        return msg;
    }
    try {
        return JSON.stringify(msg);
    } catch {
        return String(msg);
    }
};

const readPresets = (): TSavedPreset[] => {
    try {
        const raw = localStorage.getItem(PRESETS_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.slice(0, 12) : [];
    } catch {
        return [];
    }
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const normalizeStakeInput = (value: unknown): string =>
    typeof value === 'string' || typeof value === 'number' ? String(value) : '';

const Terminal = observer(({ handleTabChange }: TTerminalProps) => {
    const { run_panel, transactions, journal, summary_card, client, blockly_store, save_modal } = useStore();
    const is_online = useNavigatorOnline();
    const { isBalanceHidden } = useBalanceVisibility();
    const { displayCurrency, rate: usdKesRate } = useDisplayCurrency();
    const showMoney = React.useCallback(
        (amount: number | string, base = 'USD', signed = false) =>
            formatDisplayMoney(amount, base, displayCurrency, usdKesRate, signed),
        [displayCurrency, usdKesRate]
    );

    const saved_settings = React.useMemo(() => readTerminalSettings(), []);
    const initialViewTab: TViewTab = saved_settings?.view_tab === 'circles' ? 'circles' : 'runner';

    const [conn_status, setConnStatus] = React.useState(connectionStatus$.getValue());
    const [view_tab, setViewTab] = React.useState<TViewTab>(initialViewTab);
    const [active_feed, setActiveFeed] = React.useState<TFeedTab>('feed');
    const [is_dragging, setIsDragging] = React.useState(false);
    const [is_uploading, setIsUploading] = React.useState(false);
    const [is_switching, setIsSwitching] = React.useState(false);
    const [show_advanced, setShowAdvanced] = React.useState(Boolean(saved_settings?.show_advanced));
    const [show_inline_circles, setShowInlineCircles] = React.useState(
        typeof saved_settings?.show_inline_circles === 'boolean' ? saved_settings.show_inline_circles : true
    );

    // Runner XML strategy source + parsed metadata
    const [strategy_name, setStrategyName] = React.useState(saved_settings?.strategy_name || '');
    const [raw_xml, setRawXml] = React.useState(saved_settings?.raw_xml || '');
    const [parsed_meta, setParsedMeta] = React.useState<TParsedBotConfig | null>(() => {
        if (saved_settings?.raw_xml) {
            try {
                return parseBotConfig(saved_settings.raw_xml);
            } catch {
                return null;
            }
        }
        return null;
    });
    const [presets, setPresets] = React.useState<TSavedPreset[]>(() => readPresets());

    // Manual + XML-synced config fields
    const [config, setConfig] = React.useState<TBotConfigValues>(() => ({
        symbol: 'R_100',
        tradeTypeCategory: 'digits',
        tradeType: 'evenodd',
        contractType: 'DIGITEVEN',
        stake: '',
        takeProfit: '',
        stopLoss: '',
        martingale: '',
        duration: '1',
        durationUnit: 't',
        prediction: '3',
        ...(saved_settings?.config || {}),
        stake: normalizeStakeInput(saved_settings?.config?.stake),
    }));
    const stakeValidationError = validateTerminalStake(config.stake, client.currency || 'USD', client.balance);

    // Multi-Strategy Instant Builder State
    const [instant_strategies, setInstantStrategies] = React.useState<TInstantStrategyCard[]>(loadSavedInstantStrategies);
    const [active_inst_id, setActiveInstId] = React.useState<string | null>(null);
    const [inst_queue_mode, setInstQueueMode] = React.useState(false);
    const [rotate_after_burst, setRotateAfterBurst] = React.useState(
        typeof saved_settings?.rotate_after_burst === 'boolean' ? saved_settings.rotate_after_burst : true
    );
    const [inst_burst_done, setInstBurstDone] = React.useState(0);

    // Market scanning / alternating toggles (optional)
    const [market_options, setMarketOptions] = React.useState<TMarketOption[]>(() => getAvailableMarkets());
    const [auto_switch_best, setAutoSwitchBest] = React.useState(Boolean(saved_settings?.auto_switch_best));
    const [best_market_info, setBestMarketInfo] = React.useState<TMarketScore | null>(null);
    const [is_scanning_best, setIsScanningBest] = React.useState(false);
    const [scan_all_vols, setScanAllVols] = React.useState(Boolean(saved_settings?.scan_all_vols));
    const [alternate_markets, setAlternateMarkets] = React.useState(Boolean(saved_settings?.alternate_markets));
    const [alternate_trigger, setAlternateTrigger] = React.useState<TAlternateTrigger>(
        saved_settings?.alternate_trigger || 'every_trade'
    );
    const [market_idx, setMarketIdx] = React.useState(0);

    // Shared Hourly Targets, Advanced Guardrails & Always-Run reconnect
    const [hourly_target_enabled, setHourlyTargetEnabled] = React.useState(
        typeof saved_settings?.hourly_target_enabled === 'boolean'
            ? saved_settings.hourly_target_enabled
            : saved_settings?.target_per_hour
              ? Number(saved_settings.target_per_hour) > 0
              : true
    );
    const [target_per_hour, setTargetPerHour] = React.useState(saved_settings?.target_per_hour ?? '');
    const [window_minutes, setWindowMinutes] = React.useState(saved_settings?.window_minutes ?? '60');
    const clockWin = useRealClockWindow(window_minutes);
    const last_clock_key_ref = React.useRef(clockWin.windowKey);
    const [target_per_min, setTargetPerMin] = React.useState(saved_settings?.target_per_min ?? '');
    const [max_loss_streak, setMaxLossStreak] = React.useState(saved_settings?.max_loss_streak ?? '');
    const [cooldown_sec, setCooldownSec] = React.useState(saved_settings?.cooldown_sec ?? '1');
    const [always_run, setAlwaysRun] = React.useState(
        typeof saved_settings?.always_run === 'boolean' ? saved_settings.always_run : true
    );
    const [direct_cmd_mode, setDirectCmdMode] = React.useState(
        typeof saved_settings?.direct_cmd_mode === 'boolean' ? saved_settings.direct_cmd_mode : true
    );

    // Timed target window state
    const [window_remaining_sec, setWindowRemainingSec] = React.useState(0);
    const [window_profit, setWindowProfit] = React.useState(0);
    const [is_window_paused, setIsWindowPaused] = React.useState(false);
    const [pause_reason, setPauseReason] = React.useState('');

    const [elapsed_sec, setElapsedSec] = React.useState(0);
    const [guard_notice, setGuardNotice] = React.useState('');
    const [is_auto_armed, setIsAutoArmed] = React.useState(false);
    const [waiting_entry, setWaitingEntry] = React.useState(false);
    const [smart_entry, setSmartEntry] = React.useState<TSmartEntryConfig>(() =>
        loadSmartEntryConfig(SMART_ENTRY_STORAGE_KEYS.TERMINAL)
    );
    const [term_logs, setTermLogs] = React.useState<{ id: string; time: string; text: string; tone: string }[]>([]);
    const entry_tracker_ref = React.useRef(createEntryTracker());
    const waiting_entry_ref = React.useRef(false);
    waiting_entry_ref.current = waiting_entry;

    const file_input_ref = React.useRef<HTMLInputElement>(null);
    const user_wants_running_ref = React.useRef(false);
    const switching_ref = React.useRef(false);
    const window_paused_ref = React.useRef(false);
    const window_started_ref = React.useRef<number | null>(null);
    const window_profit_ref = React.useRef(0);
    const window_resume_at_ref = React.useRef<number | null>(null);
    const processed_ids_ref = React.useRef<Set<string>>(new Set());
    const run_profit_ref = React.useRef(0);
    const timed_trades_ref = React.useRef<TTimedTrade[]>([]);
    const loss_streak_ref = React.useRef(0);
    const prev_conn_ref = React.useRef(conn_status);
    const reconnect_resume_ref = React.useRef(false);
    const inst_strategies_ref = React.useRef<TInstantStrategyCard[]>(instant_strategies);
    const inst_queue_ref = React.useRef(inst_queue_mode);
    const active_inst_ref = React.useRef<string | null>(active_inst_id);
    const inst_burst_count_ref = React.useRef(0);

    inst_strategies_ref.current = instant_strategies;
    inst_queue_ref.current = inst_queue_mode;
    active_inst_ref.current = active_inst_id;

    // Persist Smart Entry Trigger config
    React.useEffect(() => {
        saveSmartEntryConfig(SMART_ENTRY_STORAGE_KEYS.TERMINAL, smart_entry);
    }, [smart_entry]);

    // Auto-sync Smart Entry Trigger whenever user edits Terminal market / trade type / contract / prediction
    React.useEffect(() => {
        setSmartEntry(prev =>
            syncSmartEntryWithTrade(prev, {
                symbol: config.symbol,
                tradeType: config.tradeType,
                contractType: config.contractType,
                prediction: config.prediction,
            })
        );
    }, [config.symbol, config.tradeType, config.contractType, config.prediction]);

    const live_entry_stream = useLiveTickStream(
        smart_entry.enabled && smart_entry.mode !== 'off' ? config.symbol : '',
        Math.max(100, smart_entry.sampleWindow || 100)
    );
    const live_digits_ref = React.useRef<number[]>([]);
    const live_prices_ref = React.useRef<number[]>([]);
    const smart_entry_ref = React.useRef<TSmartEntryConfig>(smart_entry);
    const config_ref = React.useRef<TBotConfigValues>(config);
    live_digits_ref.current = live_entry_stream.digits;
    live_prices_ref.current = live_entry_stream.prices;
    smart_entry_ref.current = smart_entry;
    config_ref.current = config;
    const smart_entry_eval = React.useMemo(() => {
        if (!smart_entry.enabled || smart_entry.mode === 'off') return null;
        return evaluateSmartEntry(
            live_entry_stream.digits,
            smart_entry,
            entry_tracker_ref.current,
            {
                symbol: config.symbol,
                tradeType: config.tradeType,
                contractType: config.contractType,
                prediction: config.prediction,
            },
            live_entry_stream.prices
        );
    }, [
        live_entry_stream.digits,
        live_entry_stream.prices,
        live_entry_stream.lastUpdatedAt,
        smart_entry,
        config.symbol,
        config.tradeType,
        config.contractType,
        config.prediction,
    ]);

    // Persist instant strategies automatically
    React.useEffect(() => {
        try {
            localStorage.setItem(INSTANT_STRATEGIES_KEY, JSON.stringify(instant_strategies.slice(0, 12)));
        } catch {
            // ignore
        }
    }, [instant_strategies]);

    // Persist Terminal settings & loaded XML across refreshes and reconnects
    React.useEffect(() => {
        const timer = setTimeout(() => {
            try {
                const payload = {
                    view_tab,
                    show_advanced,
                    show_inline_circles,
                    strategy_name,
                    raw_xml: raw_xml.length <= TERMINAL_XML_MAX_CHARS ? raw_xml : '',
                    config,
                    rotate_after_burst,
                    auto_switch_best,
                    scan_all_vols,
                    alternate_markets,
                    alternate_trigger,
                    hourly_target_enabled,
                    target_per_hour,
                    window_minutes,
                    target_per_min,
                    max_loss_streak,
                    cooldown_sec,
                    always_run,
                    direct_cmd_mode,
                };
                localStorage.setItem(TERMINAL_SETTINGS_KEY, JSON.stringify(payload));
            } catch {
                // ignore storage quota errors
            }
        }, 300);
        return () => clearTimeout(timer);
    }, [
        view_tab,
        show_advanced,
        show_inline_circles,
        strategy_name,
        raw_xml,
        config,
        rotate_after_burst,
        auto_switch_best,
        scan_all_vols,
        alternate_markets,
        alternate_trigger,
        hourly_target_enabled,
        target_per_hour,
        window_minutes,
        target_per_min,
        max_loss_streak,
        cooldown_sec,
        always_run,
        direct_cmd_mode,
    ]);

    const logTerm = React.useCallback((text: string, tone: 'info' | 'ok' | 'warn' | 'err' = 'info') => {
        const time = new Date().toTimeString().slice(0, 8);
        setTermLogs(prev => [{ id: `${Date.now()}-${Math.random()}`, time, text, tone }, ...prev].slice(0, MAX_VISIBLE_LOGS));
    }, []);

    React.useEffect(() => {
        const subscription = connectionStatus$.subscribe(setConnStatus);
        return () => subscription.unsubscribe();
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

    const active_pool = React.useMemo(() => {
        if (scan_all_vols) return vol_markets;
        const selected = market_options.find(m => m.symbol === config.symbol);
        if (alternate_markets) {
            const others = vol_markets.slice(0, 5);
            if (selected && !others.some(m => m.symbol === selected.symbol)) return [selected, ...others];
            return others.length > 0 ? others : DEFAULT_VOLATILITY_MARKETS.slice(0, 5);
        }
        return selected ? [selected] : [DEFAULT_VOLATILITY_MARKETS[0]];
    }, [scan_all_vols, alternate_markets, market_options, vol_markets, config.symbol]);

    const current_market = active_pool[market_idx % active_pool.length] || DEFAULT_VOLATILITY_MARKETS[0];
    const selected_tt_item =
        TRADE_TYPE_CATALOG.find(item => item.tradeType === config.tradeType) || TRADE_TYPE_CATALOG[0];

    const is_running = run_panel.is_running || terminalDirectEngine.isRunning();
    const is_busy = is_running || run_panel.has_open_contract || terminalDirectEngine.hasOpenContract() || is_switching;
    const currency = client.currency || 'USD';
    const stats = transactions.statistics;
    const total_profit = Number(stats.total_profit) || 0;
    const win_rate = stats.number_of_runs > 0 ? (stats.won_contracts / stats.number_of_runs) * 100 : 0;

    // Session uptime timer (persists across market/strategy rotations)
    React.useEffect(() => {
        if (!is_auto_armed && !is_running) return;
        const id = setInterval(() => setElapsedSec(prev => prev + 1), 1000);
        return () => clearInterval(id);
    }, [is_auto_armed, is_running]);

    const applyUploadedXml = React.useCallback(
        async (xmlText: string, fileName: string, syncToWorkspace = true) => {
            const meta = parseBotConfig(xmlText);
            setRawXml(xmlText);
            setStrategyName(fileName);
            setParsedMeta(meta);
            const ttMeta = TRADE_TYPE_CATALOG.find(item => item.tradeType === meta.tradeType);
            setConfig(prev => ({
                symbol: meta.symbol || prev.symbol || 'R_100',
                tradeTypeCategory: meta.tradeTypeCategory || prev.tradeTypeCategory || 'digits',
                tradeType: meta.tradeType || prev.tradeType || 'evenodd',
                contractType: meta.contractType || prev.contractType || 'both',
                stake: meta.stake || prev.stake,
                takeProfit: meta.takeProfit || '',
                stopLoss: meta.stopLoss || '',
                martingale: meta.martingale || '',
                duration: meta.duration || prev.duration || '1',
                durationUnit: meta.durationUnit || 't',
                prediction: ttMeta?.needsPrediction ? (meta.prediction !== '' ? meta.prediction : prev.prediction) : '',
                barrier: ttMeta?.needsBarrier ? (meta.barrier !== '' ? meta.barrier : prev.barrier || '') : '',
            }));
            setMarketIdx(0);
            setGuardNotice('');
            logTerm(
                `Loaded "${fileName}" · ${meta.symbol} · ${meta.analysis.tradeTypeLabel} · Stake: ${meta.stake || '—'} · ${meta.duration || '—'}${meta.durationUnit || ''}`,
                'ok'
            );

            if (syncToWorkspace && window.Blockly?.derivWorkspace && !switching_ref.current && !run_panel.is_running) {
                await load({
                    block_string: xmlText,
                    file_name: fileName,
                    workspace: window.Blockly.derivWorkspace,
                    from: save_types.LOCAL,
                    drop_event: null,
                    strategy_id: null,
                    showIncompatibleStrategyDialog: false,
                });
            }
        },
        [logTerm, run_panel.is_running]
    );

    // Receive strategies sent from Bot Builder toolbar ("Import to Terminal")
    React.useEffect(() => {
        const pending = consumePendingTerminalImport();
        if (pending) {
            applyUploadedXml(pending.xml, pending.name, false);
            setViewTab('runner');
        }
        const onBridgeImport = (payload: TTerminalBridgePayload) => {
            if (payload?.xml) {
                applyUploadedXml(payload.xml, payload.name || 'DBot Strategy', false);
                consumePendingTerminalImport();
                setViewTab('runner');
            }
        };
        globalObserver.register(TERMINAL_IMPORT_EVENT, onBridgeImport);
        return () => globalObserver.unregister(TERMINAL_IMPORT_EVENT, onBridgeImport);
    }, [applyUploadedXml]);

    const buildPatchedXml = React.useCallback(
        (marketOverride?: TMarketOption) => {
            if (!raw_xml) return '';
            const mkt =
                marketOverride ||
                market_options.find(m => m.symbol === config.symbol) ||
                DEFAULT_VOLATILITY_MARKETS.find(m => m.symbol === config.symbol) ||
                current_market;
            return applyBotConfigToXml(raw_xml, config, mkt);
        },
        [raw_xml, config, market_options, current_market]
    );

    const buildStrategyParams = React.useCallback(
        (card: TInstantStrategyCard) => {
            const list = getMarketsForGroup(card.volGroup);
            const mkt = list.find(m => m.symbol === card.symbol) || list[0] || current_market;
            const tt = TRADE_TYPE_CATALOG.find(t => t.tradeType === card.tradeType) || TRADE_TYPE_CATALOG[0];
            return {
                name: card.name || 'Instant Strategy',
                market: mkt,
                currency: client.currency || 'USD',
                tradeTypeCategory: tt.category,
                tradeType: tt.tradeType,
                contractType: card.contractType,
                prediction: card.prediction,
                stake: card.stake,
                duration: card.ticks,
                durationUnit: 't',
                martingale: card.martingale,
                takeProfit: card.takeProfit,
                stopLoss: card.stopLoss,
                conditions: card.conditions,
                burstRuns: card.burstRuns,
                reanalyzePauseSec: card.reanalyzePauseSec,
            };
        },
        [client.currency, current_market, getMarketsForGroup]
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

    const loadAndRun = React.useCallback(
        async (marketOverride?: TMarketOption, reason = '', xmlOverride?: string, nameOverride?: string) => {
            if (!client.is_logged_in) {
                run_panel.showLoginDialog();
                return false;
            }
            const strategyStake = xmlOverride ? parseBotConfig(xmlOverride).stake : config.stake;
            const stakeError = validateTerminalStake(strategyStake, client.currency || 'USD', client.balance);
            if (stakeError) {
                botNotification(localize(stakeError));
                return false;
            }
            const mkt = marketOverride || current_market;

            // Headless Direct CMD Execution: bypass Blockly XML & JSInterpreter completely for zero lag!
            if (direct_cmd_mode && !xmlOverride) {
                const directEngineWasActive =
                    terminalDirectEngine.isRunning() || terminalDirectEngine.hasOpenContract();
                if (!directEngineWasActive && (run_panel.is_running || run_panel.has_open_contract)) {
                    run_panel.stopBot();
                }
                setWaitingEntry(false);
                waiting_entry_ref.current = false;
                setRunSyncStatus({ active: true, source: 'terminal', label: `CMD · ${mkt.symbol}` });
                const directStarted = terminalDirectEngine.start({
                    symbol: mkt.symbol,
                    contractType: config.contractType || 'DIGITEVEN',
                    stake: Number(config.stake),
                    maxStake: Number(client.balance),
                    maxOpenContracts: 2,
                    currency: client.currency || 'USD',
                    balance: Number(client.balance),
                    getAvailableBalance: () => Number(client.balance),
                    duration: Math.max(1, Number(config.duration) || 1),
                    durationUnit: config.durationUnit || 't',
                    prediction: config.prediction !== '' ? Number(config.prediction) : undefined,
                    barrier: config.barrier,
                    martingale: Number(config.martingale) || undefined,
                    takeProfit: Number(config.takeProfit) || undefined,
                    stopLoss: Number(config.stopLoss) || undefined,
                    onLog: logTerm,
                    onTradeSettled: ({ profit, won, totalProfit, runs }) => {
                        const result = won ? 'WIN' : 'LOSS';
                        const tradeCurrency = client.currency || 'USD';
                        logTerm(
                            `CMD ${result} · ${formatMoney(profit, tradeCurrency, true)} · Session ${formatMoney(totalProfit, tradeCurrency, true)} · Trade ${runs}`,
                            won ? 'ok' : 'warn'
                        );
                    },
                    onStatusChange: st => {
                        if (st === 'paused') {
                            setRunSyncStatus({ active: true, isPaused: true, source: 'terminal', label: 'CMD Paused' });
                        } else if (st === 'running') {
                            setRunSyncStatus({ active: true, isPaused: false, source: 'terminal', label: `CMD · ${mkt.symbol}` });
                        } else if (st === 'reconciling') {
                            setRunSyncStatus({
                                active: true,
                                isPaused: true,
                                source: 'terminal',
                                label: 'CMD · Reconciliation required',
                            });
                        } else if (st === 'stopped') {
                            setRunSyncStatus({ active: false, source: null, label: '' });
                        }
                    },
                    shouldAllowTrade: () => {
                        const se = smart_entry_ref.current;
                        if (!se.enabled || se.mode === 'off') return { allow: true };
                        const digits = live_digits_ref.current;
                        if (digits.length < 15) return { allow: true };
                        const cfg = config_ref.current;
                        const check = shouldPauseForWeakSignal(
                            digits,
                            live_prices_ref.current,
                            se,
                            {
                                symbol: cfg.symbol || mkt.symbol,
                                tradeType: cfg.tradeType,
                                contractType: cfg.contractType,
                                prediction: cfg.prediction,
                            }
                        );
                        return check.pause ? { allow: false, reason: check.reason } : { allow: true };
                    },
                });
                if (directStarted || terminalDirectEngine.hasOpenContract()) {
                    run_panel.unregisterBotListeners();
                    run_panel.registerBotListeners();
                    run_panel.setHasOpenContract(true);
                } else {
                    run_panel.unregisterBotListeners();
                }
                if (reason && directStarted) logTerm(`${reason} → Direct CMD started on ${mkt.symbol}`, 'ok');
                return directStarted;
            }

            const workspace = window.Blockly?.derivWorkspace;
            if (!workspace) {
                botNotification(localize('Strategy engine is still loading. Try again in a moment.'));
                return false;
            }
            const patched = xmlOverride || (raw_xml ? buildPatchedXml(mkt) : '');
            const runName = nameOverride || strategy_name || save_modal.bot_name || 'Strategy';

            switching_ref.current = true;
            setIsSwitching(true);
            try {
                const directEngineWasActive =
                    terminalDirectEngine.isRunning() || terminalDirectEngine.hasOpenContract();
                if (directEngineWasActive) terminalDirectEngine.stop(true, 'Strategy handover');
                if (!directEngineWasActive && (run_panel.is_running || run_panel.has_open_contract)) {
                    run_panel.onStopButtonClick();
                }
                if (!(await waitForEngineIdle(5000))) {
                    botNotification(localize('The previous strategy is still active; the new launch was cancelled.'));
                    return false;
                }

                const cooldownMs = isSpeedModeEnabled() ? 0 : Math.max(0, Number(cooldown_sec) || 0) * 1000;
                const handoffMs = isSpeedModeEnabled() ? 0 : 250;
                const waitMs = reason && cooldownMs > 0 ? Math.min(cooldownMs, 15000) : handoffMs;
                if (waitMs > 0) await sleep(waitMs);
                if (!user_wants_running_ref.current) return false;

                if (patched) {
                    const res = await load({
                        block_string: patched,
                        file_name: runName,
                        workspace,
                        from: save_types.LOCAL,
                        drop_event: null,
                        strategy_id: null,
                        showIncompatibleStrategyDialog: false,
                    });
                    if (res?.error) {
                        logTerm(`Failed to load strategy on ${mkt.display_name}.`, 'err');
                        return false;
                    }
                    if (!isSpeedModeEnabled()) await sleep(120);
                }

                if (!user_wants_running_ref.current) return false;

                logTerm(`${reason ? `${reason} → ` : ''}Running "${runName}" on ${mkt.display_name} [${mkt.symbol}]`, 'ok');
                setWaitingEntry(false);
                waiting_entry_ref.current = false;
                setRunSyncStatus({ active: true, source: 'terminal', label: `${runName} · ${mkt.symbol}` });
                await run_panel.onRunButtonClick();
                return true;
            } catch (err) {
                logTerm(`Run error: ${err instanceof Error ? err.message : String(err)}`, 'err');
                return false;
            } finally {
                switching_ref.current = false;
                setIsSwitching(false);
            }
        },
        [buildPatchedXml, client.currency, client.is_logged_in, config, cooldown_sec, current_market, direct_cmd_mode, live_entry_stream.digits, live_entry_stream.prices, logTerm, raw_xml, run_panel, save_modal.bot_name, smart_entry, strategy_name]
    );

    const stopSafely = React.useCallback(
        (reason: string, intentional = true) => {
            if (intentional) {
                user_wants_running_ref.current = false;
                setIsAutoArmed(false);
                setInstQueueMode(false);
                inst_queue_ref.current = false;
                setActiveInstId(null);
                active_inst_ref.current = null;
                inst_burst_count_ref.current = 0;
                setInstBurstDone(0);
                window_paused_ref.current = false;
                setIsWindowPaused(false);
                window_resume_at_ref.current = null;
                window_started_ref.current = null;
                setPauseReason('');
                setWindowRemainingSec(0);
                setWaitingEntry(false);
                waiting_entry_ref.current = false;
                setRunSyncStatus({ active: false, source: null, label: '' });
            }
            // Always stop Direct CMD engine synchronously first
            const directEngineWasActive = terminalDirectEngine.isRunning() || terminalDirectEngine.hasOpenContract();
            if (directEngineWasActive) {
                terminalDirectEngine.stop(true, reason);
            }
            // Hard-clear stopping lock if a previous stop hung, and always pause + stop bot safely
            if (!directEngineWasActive && (run_panel.is_running || run_panel.has_open_contract || run_panel.is_paused)) {
                run_panel.onPauseButtonClick?.();
                api_base.is_stopping = false;
                run_panel.stopBot();
            }
            setGuardNotice(intentional ? reason : '');
            logTerm(reason, intentional ? 'warn' : 'info');
        },
        [logTerm, run_panel]
    );

    // Sync with global Stop button
    React.useEffect(() => {
        const onStopAll = (reason?: string) => {
            if (user_wants_running_ref.current || waiting_entry_ref.current) {
                user_wants_running_ref.current = false;
                setIsAutoArmed(false);
                setWaitingEntry(false);
                waiting_entry_ref.current = false;
                setGuardNotice(reason || 'Stopped.');
            }
        };
        globalObserver.register(RUN_SYNC_EVENTS.STOP_ALL, onStopAll);
        return () => globalObserver.unregister(RUN_SYNC_EVENTS.STOP_ALL, onStopAll);
    }, []);

    const pauseForWindow = React.useCallback(
        (reason: string, hitProfit: number) => {
            const winNow = getRealClockWindow(Date.now(), Number(window_minutes) || 60);
            const resumeAt = winNow.endMs;

            window_paused_ref.current = true;
            window_resume_at_ref.current = resumeAt;
            setIsWindowPaused(true);
            setPauseReason(`${reason} (${winNow.startLabel}–${winNow.endLabel})`);
            setWindowRemainingSec(winNow.remainingSec);
            setGuardNotice('');

            if (terminalDirectEngine.isRunning()) {
                terminalDirectEngine.pause(reason);
            } else if ((run_panel.is_running || run_panel.has_open_contract) && !run_panel.is_paused) {
                run_panel.onPauseButtonClick?.();
            }
            setRunSyncStatus({ active: true, source: 'terminal', label: `Paused · Until ${winNow.endLabel}` });
            logTerm(
                `${reason} — Paused until real-clock window ${winNow.endLabel}:00 (${showMoney(
                    hitProfit,
                    currency,
                    true
                )}).`,
                'ok'
            );
        },
        [currency, logTerm, run_panel, showMoney, window_minutes]
    );

    const launchInstantCard = React.useCallback(
        async (card: TInstantStrategyCard, reason = 'Direct Run') => {
            const params = buildStrategyParams(card);
            const xml = generateInstantStrategyXml(params);
            setActiveInstId(card.id);
            active_inst_ref.current = card.id;
            inst_burst_count_ref.current = 0;
            setInstBurstDone(0);
            setRawXml(xml);
            setStrategyName(params.name);
            setParsedMeta(parseBotConfig(xml));
            setConfig(prev => ({ ...prev, symbol: params.market.symbol }));
            return loadAndRun(params.market, reason, xml, params.name);
        },
        [buildStrategyParams, loadAndRun]
    );

    const resumeNewWindow = React.useCallback(
        async (reason = 'New Window') => {
            window_paused_ref.current = false;
            window_resume_at_ref.current = null;
            window_started_ref.current = Date.now();
            window_profit_ref.current = 0;
            setIsWindowPaused(false);
            setPauseReason('');
            setWindowProfit(0);
            setWindowRemainingSec(Math.max(1, Number(window_minutes) || 60) * 60);
            setGuardNotice('');
            if (!user_wants_running_ref.current) return;

            if (terminalDirectEngine.isRunning()) {
                if (terminalDirectEngine.isPaused()) terminalDirectEngine.resume(reason);
                return;
            }
            const resumeAction = getExistingRunnerAction(
                Boolean(run_panel.is_running || run_panel.dbot?.is_bot_running),
                Boolean(run_panel.is_paused || run_panel.dbot?.is_bot_paused)
            );
            if (resumeAction === 'resume') {
                run_panel.onResumeButtonClick?.();
                return;
            }
            if (resumeAction === 'continue') return;

            const message = localize(
                '{{reason}}: the original strategy runner is no longer active. It was not restarted.',
                { reason }
            );
            window_paused_ref.current = true;
            setIsWindowPaused(true);
            setPauseReason(message);
            setGuardNotice(message);
            setRunSyncStatus({ active: true, isPaused: true, source: 'terminal', label: 'Paused · Runner unavailable' });
            logTerm(message, 'warn');
        },
        [logTerm, run_panel, window_minutes]
    );

    const armSession = () => {
        setGuardNotice('');
        setElapsedSec(0);
        loss_streak_ref.current = 0;
        run_profit_ref.current = 0;
        user_wants_running_ref.current = true;
        setIsAutoArmed(true);
        window_paused_ref.current = false;
        window_resume_at_ref.current = null;
        window_started_ref.current = Date.now();
        window_profit_ref.current = 0;
        setIsWindowPaused(false);
        setPauseReason('');
        setWindowProfit(0);
        setWindowRemainingSec(Math.max(1, Number(window_minutes) || 60) * 60);
        run_panel.toggleDrawer(true);
        run_panel.setActiveTabIndex(run_panel_tabs.TRANSACTIONS);
    };

    const scanAndPickBestMarket = React.useCallback(async () => {
        setIsScanningBest(true);
        try {
            const ranked = await scanBestMarkets(vol_markets, config.contractType, config.prediction || 4, 60);
            const best = ranked[0] || null;
            if (best) {
                setBestMarketInfo(best);
                setConfig(prev => ({ ...prev, symbol: best.market.symbol }));
                logTerm(
                    `Best market: ${best.market.display_name} (${best.edgePct.toFixed(1)}% ${best.edgeLabel})`,
                    'ok'
                );
            }
            return best;
        } finally {
            setIsScanningBest(false);
        }
    }, [config.contractType, config.prediction, logTerm, vol_markets]);

    const handleRunClick = async () => {
        setInstQueueMode(false);
        inst_queue_ref.current = false;
        setActiveInstId(null);
        active_inst_ref.current = null;
        armSession();
        let targetMarket = current_market;
        if (auto_switch_best) {
            const best = await scanAndPickBestMarket();
            if (best) targetMarket = best.market;
        }
        if (smart_entry.enabled && smart_entry.mode !== 'off') {
            setWaitingEntry(true);
            waiting_entry_ref.current = true;
            setRunSyncStatus({ active: true, source: 'terminal', label: `Waiting Entry · ${targetMarket.symbol}` });
            logTerm(`Smart Entry armed on ${targetMarket.display_name} (${smart_entry.mode})...`, 'info');
            return;
        }
        await loadAndRun(targetMarket, auto_switch_best ? 'Best Market Start' : 'Start');
    };

    // Launch immediately once Smart Entry Trigger hits READY
    React.useEffect(() => {
        if (!waiting_entry || !user_wants_running_ref.current || switching_ref.current || window_paused_ref.current) return;
        if (!smart_entry.enabled || smart_entry.mode === 'off') {
            setWaitingEntry(false);
            return;
        }
        if (smart_entry_eval?.ready) {
            // Only overwrite config when an Auto-Differ mode dynamically picks a digit; never reset user's chosen parameters!
            const isDynamicDiffer = ['differ_auto', 'differ_wait_rank'].includes(smart_entry.mode);
            if (isDynamicDiffer && (smart_entry_eval.contractType || smart_entry_eval.tradePrediction !== null)) {
                setConfig(prev => ({
                    ...prev,
                    contractType: smart_entry_eval.contractType || prev.contractType,
                    prediction:
                        smart_entry_eval.tradePrediction !== null
                            ? String(smart_entry_eval.tradePrediction)
                            : prev.prediction,
                }));
            }
            logTerm(`Smart Entry TRIGGERED: ${smart_entry_eval.reason}`, 'ok');
            setWaitingEntry(false);
            waiting_entry_ref.current = false;
            if (terminalDirectEngine.isRunning() && terminalDirectEngine.isPaused()) {
                terminalDirectEngine.resume(smart_entry_eval.reason);
                return;
            }
            if (run_panel.is_paused) {
                run_panel.onResumeButtonClick?.();
                setRunSyncStatus({ active: true, source: 'terminal', label: `Running · ${current_market.symbol}` });
                return;
            }
            loadAndRun(current_market, 'Smart Entry');
        }
    }, [waiting_entry, smart_entry, smart_entry_eval, current_market, loadAndRun, logTerm, run_panel]);

    // Hot-patch live Direct CMD engine config on every change (0ms latency, no restart)
    React.useEffect(() => {
        if (!terminalDirectEngine.isRunning()) return;
        terminalDirectEngine.updateConfig({
            symbol: config.symbol,
            contractType: config.contractType || 'DIGITEVEN',
            stake: Number(config.stake),
            currency: client.currency || 'USD',
            balance: Number(client.balance),
            duration: Math.max(1, Number(config.duration) || 1),
            durationUnit: config.durationUnit || 't',
            prediction: config.prediction !== '' ? Number(config.prediction) : undefined,
            barrier: config.barrier,
            martingale: Number(config.martingale) || undefined,
            takeProfit: Number(config.takeProfit) || undefined,
            stopLoss: Number(config.stopLoss) || undefined,
        });
    }, [
        config.symbol,
        config.contractType,
        config.stake,
        config.duration,
        config.durationUnit,
        config.prediction,
        config.barrier,
        config.martingale,
        config.takeProfit,
        config.stopLoss,
        client.balance,
    ]);

    // LIVE: Sync dynamic Differ prediction on the running Terminal + TradeEngine whenever signal shifts
    React.useEffect(() => {
        if (!smart_entry.enabled || !['differ_auto', 'differ_wait_rank'].includes(smart_entry.mode)) return;
        if (!smart_entry_eval || smart_entry_eval.tradePrediction === null) return;
        const nextPred = String(smart_entry_eval.tradePrediction);
        if (config.prediction !== nextPred) {
            setConfig(prev => ({
                ...prev,
                prediction: nextPred,
                contractType: smart_entry_eval.contractType || prev.contractType,
            }));
            // Directly patch the live running TradeEngine so next trade immediately uses the new prediction
            const engine = run_panel?.dbot?.interpreter?.bot?.tradeEngine;
            if (engine?.tradeOptions && (run_panel.is_running || user_wants_running_ref.current)) {
                engine.tradeOptions.prediction = Number(nextPred);
                if (smart_entry_eval.contractType) {
                    engine.activeRecoveryContractType = smart_entry_eval.contractType;
                }
            }
            if (user_wants_running_ref.current || run_panel.is_running) {
                logTerm(`Live signal shift: Differ prediction updated to #${nextPred}`, 'info');
            }
        }
    }, [smart_entry.enabled, smart_entry.mode, smart_entry_eval, config.prediction, run_panel, logTerm]);

    // LIVE: Per-tick weak/invalid signal guard — pauses immediately BEFORE more losing trades happen
    React.useEffect(() => {
        if (!smart_entry.enabled || smart_entry.mode === 'off') return;
        const activeCmd = terminalDirectEngine.isRunning() && !terminalDirectEngine.isPaused();
        const activeBlockly = run_panel.is_running && !run_panel.is_paused;
        if ((!activeCmd && !activeBlockly) || waiting_entry_ref.current || window_paused_ref.current) return;
        const check = shouldPauseForWeakSignal(live_entry_stream.digits, live_entry_stream.prices, smart_entry, {
            symbol: config.symbol,
            tradeType: config.tradeType,
            contractType: config.contractType,
            prediction: config.prediction,
        });
        if (check.pause) {
            if (activeCmd) terminalDirectEngine.pause(check.reason);
            if (activeBlockly) run_panel.onPauseButtonClick?.();
            setWaitingEntry(true);
            waiting_entry_ref.current = true;
            setRunSyncStatus({ active: true, isPaused: true, source: 'terminal', label: 'Paused · Signal Weak' });
            logTerm(`AUTO-PAUSED: ${check.reason}`, 'warn');
            botNotification(localize('Paused: {{r}}', { r: check.reason }));
        }
    }, [
        live_entry_stream.digits,
        live_entry_stream.prices,
        live_entry_stream.lastUpdatedAt,
        smart_entry,
        config.symbol,
        config.tradeType,
        config.contractType,
        config.prediction,
        run_panel,
        logTerm,
    ]);

    // Register global Run/Stop button sync for Terminal tab
    React.useEffect(() => {
        return registerTabRunner(DBOT_TABS.TERMINAL, {
            run: () => handleRunClick(),
            stop: () => stopSafely('Stopped via Run Panel.', true),
            pause: () => {
                if (terminalDirectEngine.isRunning()) terminalDirectEngine.pause('Paused via Run Panel');
            },
            resume: () => {
                if (terminalDirectEngine.isRunning()) terminalDirectEngine.resume('Resumed via Run Panel');
            },
            isActive: () => user_wants_running_ref.current || waiting_entry_ref.current || terminalDirectEngine.isRunning(),
        });
    });

    const handleRunSingleInstant = async (card: TInstantStrategyCard) => {
        setInstQueueMode(false);
        inst_queue_ref.current = false;
        armSession();
        await launchInstantCard(card, 'Instant Run');
    };

    const handleRunActiveInstantStrategies = async () => {
        const enabled = instant_strategies.filter(s => s.enabled);
        if (enabled.length === 0) {
            botNotification(localize('Activate at least one strategy first.'));
            return;
        }
        setInstQueueMode(enabled.length > 1);
        inst_queue_ref.current = enabled.length > 1;
        armSession();
        logTerm(`Running ${enabled.length} active instant strateg${enabled.length === 1 ? 'y' : 'ies'}: ${enabled.map(s => s.name).join(', ')}`, 'info');
        await launchInstantCard(enabled[0], enabled.length > 1 ? 'Multi-Strategy Start' : 'Instant Run');
    };

    const handleStopClick = () => stopSafely('Bot stopped by user.', true);

    // Real-clock aligned hourly target window rollover & auto-resume
    React.useEffect(() => {
        setWindowRemainingSec(clockWin.remainingSec);
        if (clockWin.windowKey === last_clock_key_ref.current) return;
        last_clock_key_ref.current = clockWin.windowKey;
        window_profit_ref.current = 0;
        setWindowProfit(0);
        if (window_paused_ref.current && user_wants_running_ref.current && !switching_ref.current) {
            logTerm(`Real-clock window ${clockWin.startLabel}–${clockWin.endLabel} started — resuming!`, 'ok');
            resumeNewWindow(`Clock ${clockWin.startLabel}–${clockWin.endLabel}`);
        } else if (is_auto_armed) {
            logTerm(`Real-clock window rolled to ${clockWin.startLabel}–${clockWin.endLabel} — window profit reset.`, 'info');
        }
    }, [clockWin.windowKey, clockWin.remainingSec, clockWin.startLabel, clockWin.endLabel, is_auto_armed, logTerm, resumeNewWindow]);

    // Always-Run auto-reconnect
    React.useEffect(() => {
        const prev = prev_conn_ref.current;
        prev_conn_ref.current = conn_status;

        if (prev === CONNECTION_STATUS.OPENED && conn_status !== CONNECTION_STATUS.OPENED) {
            if (user_wants_running_ref.current && always_run) {
                reconnect_resume_ref.current = true;
                logTerm('Connection dropped. Always-Run active — waiting to reconnect...', 'warn');
            }
        } else if (conn_status === CONNECTION_STATUS.OPENED && prev !== CONNECTION_STATUS.OPENED) {
            if (reconnect_resume_ref.current && user_wants_running_ref.current && always_run && !switching_ref.current && !window_paused_ref.current) {
                reconnect_resume_ref.current = false;
                logTerm('Connection restored! Continuing the existing strategy...', 'ok');
                setTimeout(() => {
                    if (user_wants_running_ref.current && always_run && !switching_ref.current && !window_paused_ref.current) {
                        if (terminalDirectEngine.isRunning()) {
                            if (terminalDirectEngine.isPaused()) terminalDirectEngine.resume('Connection restored');
                            return;
                        }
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
                        setGuardNotice(localize(message));
                        setRunSyncStatus({ active: true, isPaused: true, source: 'terminal', label: 'Paused · Runner unavailable' });
                        logTerm(message, 'warn');
                    }
                }, 2000);
            }
        }
    }, [always_run, conn_status, logTerm, run_panel]);

    // Guardrails + Multi-Strategy Burst Rotation + Optional Market Rotation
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

        let lastWon = true;
        const now = Date.now();
        newlySettled.reverse().forEach(c => {
            const profit = Number(c.profit) || 0;
            const won = profit > 0;
            lastWon = won;
            timed_trades_ref.current.push({ ts: now, profit, won });
            window_profit_ref.current += profit;
            run_profit_ref.current += profit;
            inst_burst_count_ref.current += 1;
            loss_streak_ref.current = won ? 0 : loss_streak_ref.current + 1;
        });
        setWindowProfit(window_profit_ref.current);
        setInstBurstDone(inst_burst_count_ref.current);
        timed_trades_ref.current = timed_trades_ref.current.filter(t => now - t.ts <= 3600000);

        if (!user_wants_running_ref.current) return;

        const currentWindowProfit = window_profit_ref.current;
        const profitMin = timed_trades_ref.current.filter(t => now - t.ts <= 60000).reduce((s, t) => s + t.profit, 0);

        const tp = Number(config.takeProfit);
        const sl = Number(config.stopLoss);
        const tph = Number(target_per_hour);
        const tpm = Number(target_per_min);
        const mls = Number(max_loss_streak);

        const currentRunProfit = run_profit_ref.current;

        if (config.takeProfit !== '' && Number.isFinite(tp) && tp > 0 && currentRunProfit >= tp && !inst_queue_ref.current) {
            stopSafely(`Take Profit reached (${showMoney(currentRunProfit, currency, true)}).`, true);
            emitTradeTargetResult({
                type: 'tp',
                profit: currentRunProfit,
                currency,
                target: tp,
                reason: `Take Profit target of ${showMoney(tp, currency)} reached!`,
                runs: stats.number_of_runs,
                wins: stats.won_contracts,
                losses: stats.lost_contracts,
                onReset: () => run_panel.clearStat(),
            });
            return;
        }
        if (config.stopLoss !== '' && Number.isFinite(sl) && sl > 0 && currentRunProfit <= -sl && !inst_queue_ref.current) {
            stopSafely(`Stop Loss reached (${showMoney(currentRunProfit, currency, true)}).`, true);
            emitTradeTargetResult({
                type: 'sl',
                profit: currentRunProfit,
                currency,
                target: sl,
                reason: `Stop Loss limit of ${showMoney(sl, currency)} reached.`,
                runs: stats.number_of_runs,
                wins: stats.won_contracts,
                losses: stats.lost_contracts,
                onReset: () => run_panel.clearStat(),
            });
            return;
        }
        if (
            !window_paused_ref.current &&
            hourly_target_enabled &&
            target_per_hour !== '' &&
            Number.isFinite(tph) &&
            tph > 0 &&
            currentWindowProfit >= tph
        ) {
            pauseForWindow(
                `Target / ${window_minutes || 60}m reached (${showMoney(currentWindowProfit, currency, true)} / ${showMoney(tph, currency, true)})`,
                currentWindowProfit
            );
            emitTradeTargetResult({
                type: 'tp',
                profit: currentWindowProfit,
                currency,
                target: tph,
                reason: `Window target (${window_minutes || 60}m) achieved! Bot paused until next window.`,
                runs: stats.number_of_runs,
                wins: stats.won_contracts,
                losses: stats.lost_contracts,
            });
            return;
        }
        if (target_per_min !== '' && Number.isFinite(tpm) && tpm > 0 && profitMin >= tpm) {
            stopSafely(`Per-Minute Target reached (${showMoney(profitMin, currency, true)} / min).`, true);
            emitTradeTargetResult({
                type: 'tp',
                profit: profitMin,
                currency,
                target: tpm,
                reason: `Per-minute profit target of ${showMoney(tpm, currency)} reached!`,
                runs: stats.number_of_runs,
                wins: stats.won_contracts,
                losses: stats.lost_contracts,
            });
            return;
        }
        if (max_loss_streak !== '' && Number.isFinite(mls) && mls > 0 && loss_streak_ref.current >= mls) {
            stopSafely(`Max consecutive losses reached (${loss_streak_ref.current}).`, true);
            emitTradeTargetResult({
                type: 'sl',
                profit: total_profit,
                currency,
                reason: `Max consecutive losses (${loss_streak_ref.current}) reached — bot stopped safely.`,
                runs: stats.number_of_runs,
                wins: stats.won_contracts,
                losses: stats.lost_contracts,
                onReset: () => run_panel.clearStat(),
            });
            return;
        }

        if (window_paused_ref.current) return;

        if (smart_entry.enabled && smart_entry.mode === 'even_odd_smart' && smart_entry.eoPauseOnOppAppear) {
            if (shouldPauseEvenOddBurst(live_entry_stream.digits, smart_entry.eoTarget)) {
                if (run_panel.is_running || run_panel.has_open_contract) run_panel.stopBot();
                setWaitingEntry(true);
                waiting_entry_ref.current = true;
                setRunSyncStatus({ active: true, source: 'terminal', label: 'Paused · Re-analyzing' });
                logTerm('Even/Odd burst paused: opposite digits appeared — re-analyzing...', 'warn');
                return;
            }
        }

        // Active multi-strategy burst rotation (after N consecutive runs, rotate to next enabled strategy)
        if (inst_queue_ref.current && rotate_after_burst && !switching_ref.current) {
            const enabled = inst_strategies_ref.current.filter(s => s.enabled);
            const curCard = enabled.find(s => s.id === active_inst_ref.current) || enabled[0];
            const burstLimit = Math.max(1, curCard?.burstRuns || 3);
            if (enabled.length > 1 && inst_burst_count_ref.current >= burstLimit) {
                const curIdx = enabled.findIndex(s => s.id === curCard?.id);
                const nextCard = enabled[(curIdx + 1) % enabled.length];
                const pauseMs = Math.min(30000, Math.max(1000, (curCard?.reanalyzePauseSec || 5) * 1000));
                logTerm(
                    `Completed ${burstLimit}× burst on ${curCard.name}. Pausing ${Math.round(pauseMs / 1000)}s to re-analyze → rotating to ${nextCard.name}.`,
                    'info'
                );
                setTimeout(() => {
                    if (user_wants_running_ref.current && !switching_ref.current && !window_paused_ref.current) {
                        launchInstantCard(nextCard, `Rotate → ${nextCard.name}`);
                    }
                }, pauseMs);
                return;
            }
        }

        // Optional Runner market rotation (best-market scan OR round-robin)
        const shouldRotate =
            !active_inst_ref.current &&
            (auto_switch_best || scan_all_vols || alternate_markets) &&
            (alternate_trigger === 'every_trade' ||
                (alternate_trigger === 'on_loss' && !lastWon) ||
                (alternate_trigger === 'after_2_losses' && !lastWon && loss_streak_ref.current >= 2));

        if (shouldRotate && !switching_ref.current) {
            if (!lastWon && alternate_trigger === 'after_2_losses') loss_streak_ref.current = 0;
            if (auto_switch_best) {
                setTimeout(async () => {
                    if (!user_wants_running_ref.current || switching_ref.current) return;
                    const best = await scanAndPickBestMarket();
                    if (best && user_wants_running_ref.current && !switching_ref.current) {
                        loadAndRun(best.market, `Best (${best.edgePct.toFixed(0)}% ${best.edgeLabel})`);
                    }
                }, 300);
            } else if (active_pool.length > 1) {
                const nextIdx = (market_idx + 1) % active_pool.length;
                const nextMkt = active_pool[nextIdx];
                setMarketIdx(nextIdx);
                setConfig(prev => ({ ...prev, symbol: nextMkt.symbol }));
                const modeLabel = scan_all_vols ? 'Scan Volatilities' : 'Alternate Market';
                setTimeout(() => {
                    if (user_wants_running_ref.current && !switching_ref.current) loadAndRun(nextMkt, modeLabel);
                }, 300);
            }
        }
    }, [
        transactions.transactions,
        transactions.transactions.length,
        active_pool,
        alternate_markets,
        alternate_trigger,
        auto_switch_best,
        config.stopLoss,
        config.takeProfit,
        currency,
        hourly_target_enabled,
        launchInstantCard,
        loadAndRun,
        logTerm,
        market_idx,
        max_loss_streak,
        pauseForWindow,
        rotate_after_burst,
        scan_all_vols,
        scanAndPickBestMarket,
        stopSafely,
        target_per_hour,
        target_per_min,
        total_profit,
        window_minutes,
    ]);

    const uploadStrategy = async (file?: File) => {
        if (!file || is_busy || is_uploading) return;
        if (!/\.xml$/i.test(file.name) || file.size > MAX_FILE_BYTES) {
            botNotification(localize('Choose a valid .xml strategy file up to 2 MB.'));
            return;
        }
        setIsUploading(true);
        try {
            const text = await file.text();
            await applyUploadedXml(text, file.name.replace(/\.xml$/i, ''));
            botNotification(localize('Strategy configs loaded!'));
        } catch (err) {
            botNotification(err instanceof Error ? err.message : localize('Failed to read strategy file.'));
        } finally {
            setIsUploading(false);
        }
    };

    const handleDownloadXml = () => {
        if (!raw_xml) {
            botNotification(localize('Upload or generate a strategy first.'));
            return;
        }
        const patched = buildPatchedXml();
        const exportName = `${strategy_name || 'dbot-strategy'}-${config.symbol || 'custom'}`;
        downloadXmlFile(patched, exportName);
        logTerm(`Saved "${exportName}.xml" (ready for Deriv DBot).`, 'ok');
    };

    const handleEditInBuilder = async (xmlOverride?: string, nameOverride?: string) => {
        const xmlToLoad = xmlOverride || (raw_xml ? buildPatchedXml() : '');
        if (!xmlToLoad) {
            handleTabChange?.(DBOT_TABS.BOT_BUILDER);
            return;
        }
        const workspace = window.Blockly?.derivWorkspace;
        if (!workspace) {
            botNotification(localize('Strategy engine is still loading. Try again in a moment.'));
            return;
        }
        const res = await load({
            block_string: xmlToLoad,
            file_name: nameOverride || strategy_name || 'strategy',
            workspace,
            from: save_types.LOCAL,
            drop_event: null,
            strategy_id: null,
            showIncompatibleStrategyDialog: false,
        });
        if (!res?.error) {
            logTerm(`Opened "${nameOverride || strategy_name || 'strategy'}" in Bot Builder.`, 'ok');
            handleTabChange?.(DBOT_TABS.BOT_BUILDER);
        } else {
            botNotification(localize('Could not load strategy into Bot Builder.'));
        }
    };

    const handleSavePreset = () => {
        if (!raw_xml) {
            botNotification(localize('Upload or generate a strategy first.'));
            return;
        }
        const preset: TSavedPreset = {
            id: `preset-${Date.now()}`,
            name: strategy_name || 'Saved Strategy',
            xml: raw_xml,
            config: { ...config },
            scanAllVolatilities: scan_all_vols,
            alternateMarkets: alternate_markets,
            alternateTrigger: alternate_trigger,
            targetPerHour: target_per_hour,
            windowMinutes: window_minutes,
            targetPerMin: target_per_min,
            maxConsecutiveLosses: max_loss_streak,
            cooldownSec: cooldown_sec,
            alwaysRun: always_run,
            savedAt: Date.now(),
        };
        const next = [preset, ...presets.filter(p => p.name !== preset.name)].slice(0, 12);
        setPresets(next);
        try {
            localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(next));
            botNotification(localize('Saved preset: {{name}}', { name: preset.name }));
        } catch {
            botNotification(localize('Could not save preset (storage full).'));
        }
    };

    const loadPreset = (preset: TSavedPreset) => {
        if (is_busy) {
            botNotification(localize('Stop the running bot before switching presets.'));
            return;
        }
        setRawXml(preset.xml);
        setStrategyName(preset.name);
        setParsedMeta(parseBotConfig(preset.xml));
        setConfig(preset.config);
        setScanAllVols(preset.scanAllVolatilities);
        setAlternateMarkets(preset.alternateMarkets);
        setAlternateTrigger(preset.alternateTrigger);
        setTargetPerHour(preset.targetPerHour);
        if (preset.windowMinutes) setWindowMinutes(preset.windowMinutes);
        setTargetPerMin(preset.targetPerMin);
        setMaxLossStreak(preset.maxConsecutiveLosses);
        setCooldownSec(preset.cooldownSec);
        setAlwaysRun(preset.alwaysRun);
        logTerm(`Loaded preset "${preset.name}".`, 'ok');
    };

    const deletePreset = (id: string) => {
        const next = presets.filter(p => p.id !== id);
        setPresets(next);
        try {
            localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(next));
        } catch {
            // ignore
        }
    };

    // Instant Strategy Card Helpers
    const updateInstantCard = (id: string, patch: Partial<TInstantStrategyCard>) => {
        setInstantStrategies(prev => prev.map(s => (s.id === id ? { ...s, ...patch } : s)));
    };

    const addInstantStrategy = () => {
        if (instant_strategies.length >= 6) {
            botNotification(localize('Maximum 6 instant strategies supported.'));
            return;
        }
        const next = makeInstantStrategy(instant_strategies.length + 1);
        setInstantStrategies(prev => [...prev, next]);
    };

    const removeInstantStrategy = (id: string) => {
        if (instant_strategies.length <= 1) return;
        setInstantStrategies(prev => prev.filter(s => s.id !== id));
    };

    const addConditionToCard = (cardId: string) => {
        setInstantStrategies(prev =>
            prev.map(s =>
                s.id === cardId && s.conditions.length < 4
                    ? { ...s, conditions: [...s.conditions, makeClause('last_n_gt', 1, 4)] }
                    : s
            )
        );
    };

    const updateClauseInCard = (cardId: string, clauseId: string, patch: Partial<TInstantRuleClause>) => {
        setInstantStrategies(prev =>
            prev.map(s =>
                s.id === cardId
                    ? { ...s, conditions: s.conditions.map(c => (c.id === clauseId ? { ...c, ...patch } : c)) }
                    : s
            )
        );
    };

    const removeClauseInCard = (cardId: string, clauseId: string) => {
        setInstantStrategies(prev =>
            prev.map(s =>
                s.id === cardId && s.conditions.length > 1
                    ? { ...s, conditions: s.conditions.filter(c => c.id !== clauseId) }
                    : s
            )
        );
    };

    const conn_state = !is_online
        ? { label: 'OFFLINE', tone: 'offline' }
        : conn_status === CONNECTION_STATUS.OPENED
          ? { label: 'CONNECTED', tone: 'live' }
          : { label: 'RECONNECTING', tone: 'warn' };

    const stage = is_switching
        ? { label: 'SWITCHING', tone: 'warn' }
        : STAGE_LABELS[run_panel.contract_stage] ?? STAGE_LABELS[contract_stages.NOT_RUNNING];

    const enabledInstantCount = instant_strategies.filter(s => s.enabled).length;
    const activeCardObj = instant_strategies.find(s => s.id === active_inst_id) || null;

    const visible_logs = React.useMemo(() => {
        const jRows = (journal.unfiltered_messages || [])
            .filter(item => (active_feed === 'errors' ? item.message_type === MessageTypes.ERROR : true))
            .slice(0, MAX_VISIBLE_LOGS)
            .map(item => ({
                id: item.unique_id,
                time: item.time || '--:--:--',
                type: (item.message_type || 'info').toUpperCase(),
                msg: formatMessageText(item.message, item.extra),
                tone: item.message_type === MessageTypes.ERROR ? 'error' : item.message_type === MessageTypes.SUCCESS ? 'success' : 'info',
            }));
        if (active_feed === 'errors') return jRows;
        const tRows = term_logs.map(l => ({ id: l.id, time: l.time, type: 'TERM', msg: l.text, tone: l.tone === 'err' ? 'error' : l.tone === 'ok' ? 'success' : l.tone }));
        return [...tRows, ...jRows].slice(0, MAX_VISIBLE_LOGS);
    }, [journal.unfiltered_messages, journal.unfiltered_messages.length, term_logs, active_feed]);

    const visible_trades = React.useMemo(() => {
        return (transactions.transactions || [])
            .filter(trx => trx.type === 'contract' && typeof trx.data === 'object' && trx.data)
            .slice(0, MAX_VISIBLE_TRADES);
    }, [transactions.transactions, transactions.transactions.length]);

    const open_contract = summary_card.contract_info;
    const show_open_contract = open_contract && !open_contract.is_sold && run_panel.has_open_contract;
    const open_profit = Number(open_contract?.profit) || 0;

    return (
        <div
            className={classNames('bot-terminal', {
                'bot-terminal--with-drawer': run_panel.is_drawer_open,
            })}
        >
            {/* Top Status Bar */}
            <header className='bot-terminal__header'>
                <div className='bot-terminal__status-group'>
                    <span className={`bot-terminal__pill bot-terminal__pill--${conn_state.tone}`}>
                        <span className='bot-terminal__dot' />
                        {conn_state.label}
                    </span>
                    <span className={`bot-terminal__pill bot-terminal__pill--stage-${is_window_paused ? 'warn' : stage.tone}`}>
                        {is_window_paused ? 'WINDOW PAUSED' : stage.label}
                    </span>
                    {activeCardObj && is_auto_armed && (
                        <span className='bot-terminal__pill bot-terminal__pill--auto'>
                            {activeCardObj.name} · BURST {Math.min(inst_burst_done, activeCardObj.burstRuns)}/{activeCardObj.burstRuns}
                        </span>
                    )}
                    {always_run && <span className='bot-terminal__pill bot-terminal__pill--auto'>AUTO-RESUME</span>}
                    <button
                        type='button'
                        className={`bot-terminal__pill ${direct_cmd_mode ? 'bot-terminal__pill--live' : 'bot-terminal__pill--stage-idle'}`}
                        style={{ cursor: 'pointer', border: 'none' }}
                        title={
                            direct_cmd_mode
                                ? localize('Direct CMD Mode ON: executes directly via WebSocket with zero Blockly/interpreter lag. Click to switch to Blockly XML mode.')
                                : localize('Blockly XML Mode: click to switch to Direct CMD Mode for fastest execution.')
                        }
                        onClick={() => setDirectCmdMode(prev => !prev)}
                    >
                        {direct_cmd_mode ? 'CMD DIRECT' : 'BLOCKLY MODE'}
                    </button>
                    <span className='bot-terminal__pill bot-terminal__pill--window'>
                        {clockWin.nowLabel} · {clockWin.startLabel}–{clockWin.endLabel}
                        {hourly_target_enabled
                            ? target_per_hour !== '' && Number(target_per_hour) > 0
                                ? ` · ${showMoney(window_profit, currency, true)} / ${showMoney(target_per_hour, currency)}`
                                : ' · HOURLY ON'
                            : ' · HOURLY OFF'}
                    </span>
                    <span className='bot-terminal__meta'>
                        {localize('Uptime')}: <strong>{formatDuration(elapsed_sec)}</strong>
                    </span>
                </div>
                <div className='bot-terminal__account'>
                    {client.is_logged_in ? (
                        <>
                            <span className='bot-terminal__account-id'>
                                {client.is_virtual ? 'DEMO' : 'REAL'} · {client.loginid}
                            </span>
                            <strong className='bot-terminal__balance'>
                                {isBalanceHidden ? `${MASKED_BALANCE} ${displayCurrency}` : showMoney(client.balance, currency)}
                            </strong>
                        </>
                    ) : (
                        <span className='bot-terminal__account-id'>{localize('Log in to trade')}</span>
                    )}
                </div>
            </header>

            {/* Sub-Navigation */}
            <nav className='bot-terminal__subnav'>
                <div className='bot-terminal__subnav-tabs'>
                    <button type='button' className={classNames({ active: view_tab === 'runner' })} onClick={() => setViewTab('runner')}>
                        {localize('Runner & Configs')}
                    </button>
                    <button type='button' className={classNames({ active: view_tab === 'circles' })} onClick={() => setViewTab('circles')}>
                        {localize('Circles Analysis')}
                    </button>
                </div>
                <div className='bot-terminal__subnav-actions'>
                    <button
                        type='button'
                        className='bot-terminal__link-btn'
                        onClick={() => handleTabChange?.(DBOT_TABS.STRATEGY_BUILDER)}
                    >
                        {localize('Strategy Builder')} ↗
                    </button>
                    <button type='button' className='bot-terminal__link-btn' onClick={() => handleEditInBuilder()}>
                        {localize('Edit in Bot Builder')}
                    </button>
                    <button
                        type='button'
                        className='bot-terminal__link-btn'
                        onClick={() => {
                            run_panel.toggleDrawer(true);
                            run_panel.setActiveTabIndex(run_panel_tabs.TRANSACTIONS);
                        }}
                    >
                        {localize('Transactions')}
                    </button>
                </div>
            </nav>

            {/* Window Paused Banner */}
            {is_window_paused && (
                <section className='bot-terminal__window-pause'>
                    <div className='bot-terminal__window-pause-info'>
                        <span className='bot-terminal__pause-badge'>{localize('WINDOW PAUSED')}</span>
                        <div>
                            <strong>{pause_reason || localize('Window target reached')}</strong>
                            <div className='bot-terminal__window-pause-sub'>
                                {localize('Next real-clock window starts at')} <strong>{clockWin.endLabel}:00</strong> ({formatCountdown(clockWin.remainingSec)})
                            </div>
                        </div>
                    </div>
                    <div className='bot-terminal__window-pause-actions'>
                        <button type='button' className='bot-terminal__btn bot-terminal__btn--run' onClick={() => resumeNewWindow('Manual Resume')}>
                            {localize('Resume Now')}
                        </button>
                        <button type='button' className='bot-terminal__btn bot-terminal__btn--stop' onClick={handleStopClick}>
                            {localize('Stop Bot')}
                        </button>
                    </div>
                </section>
            )}

            {guard_notice && <div className='bot-terminal__notice'>{guard_notice}</div>}

            {/* VIEW 1: CIRCLES ANALYSIS */}
            {view_tab === 'circles' && (
                <section className='bot-terminal__panel'>
                    <div className='bot-terminal__inline-row'>
                        <label className='bot-terminal__field bot-terminal__field--compact'>
                            <span>{localize('Analyze Market')}</span>
                            <select value={config.symbol} onChange={e => setConfig(prev => ({ ...prev, symbol: e.target.value }))}>
                                {market_options.map(m => (
                                    <option key={m.symbol} value={m.symbol}>
                                        {m.display_name} ({m.symbol})
                                    </option>
                                ))}
                            </select>
                        </label>
                        <span className='bot-terminal__hint'>
                            {localize('Click any digit circle to set your Prediction ({{p}}).', { p: config.prediction || '0' })}
                        </span>
                    </div>
                    <DigitCirclesAnalysis
                        symbol={config.symbol}
                        selectedPrediction={config.prediction}
                        tradeType={config.tradeType}
                        contractType={config.contractType}
                        onSelectDigit={d => {
                            setConfig(prev => ({ ...prev, prediction: String(d) }));
                            botNotification(localize('Prediction set to {{d}}', { d }));
                        }}
                    />
                </section>
            )}

            {/* VIEW 2: MULTI-STRATEGY INSTANT BUILDER (Run Directly!) */}
            {view_tab === 'instant' && (
                <div className='inst-workspace'>
                    {/* Top Shared Control Bar: Run Active Strategies + Hourly Target Config */}
                    <section className='bot-terminal__panel inst-topbar'>
                        <div className='inst-topbar__left'>
                            {!is_auto_armed && !run_panel.is_stop_button_visible ? (
                                <button
                                    type='button'
                                    className='bot-terminal__btn bot-terminal__btn--run'
                                    disabled={enabledInstantCount === 0 || blockly_store.is_loading}
                                    onClick={handleRunActiveInstantStrategies}
                                >
                                    {localize('Run Active')} ({enabledInstantCount})
                                </button>
                            ) : (
                                <button
                                    type='button'
                                    className='bot-terminal__btn bot-terminal__btn--stop'
                                    onClick={handleStopClick}
                                >
                                    {localize('Stop All')}
                                </button>
                            )}
                            <button
                                type='button'
                                className='bot-terminal__btn bot-terminal__btn--secondary'
                                onClick={addInstantStrategy}
                            >
                                + {localize('Add Strategy')}
                            </button>
                            <label className='bot-terminal__toggle'>
                                <input
                                    type='checkbox'
                                    checked={rotate_after_burst}
                                    onChange={e => setRotateAfterBurst(e.target.checked)}
                                />
                                <span>{localize('Rotate active strategies after each burst')}</span>
                            </label>
                        </div>

                        <div className='inst-topbar__targets'>
                            <label className='bot-terminal__inline-field'>
                                <span>{localize('Target / Hour')}</span>
                                <input
                                    type='number'
                                    min='0'
                                    step='0.01'
                                    placeholder='—'
                                    value={target_per_hour}
                                    onChange={e => setTargetPerHour(e.target.value)}
                                />
                            </label>
                            <label className='bot-terminal__inline-field'>
                                <span>{localize('Window (min)')}</span>
                                <input
                                    type='number'
                                    min='1'
                                    max='1440'
                                    step='1'
                                    placeholder='60'
                                    value={window_minutes}
                                    onChange={e => setWindowMinutes(e.target.value)}
                                />
                            </label>
                            <label className='bot-terminal__toggle'>
                                <input type='checkbox' checked={always_run} onChange={e => setAlwaysRun(e.target.checked)} />
                                <span>{localize('Always-Run')}</span>
                            </label>
                        </div>
                    </section>

                    {/* Strategy Cards Grid */}
                    <div className='inst-cards'>
                        {instant_strategies.map(card => {
                            const cardMarkets = getMarketsForGroup(card.volGroup);
                            const cardMarket = cardMarkets.find(m => m.symbol === card.symbol) || cardMarkets[0] || current_market;
                            const ttItem = TRADE_TYPE_CATALOG.find(t => t.tradeType === card.tradeType) || TRADE_TYPE_CATALOG[0];
                            const params = buildStrategyParams(card);
                            const isCardRunning = active_inst_id === card.id && (is_auto_armed || is_running);

                            return (
                                <section
                                    key={card.id}
                                    className={classNames('bot-terminal__panel inst-card', {
                                        'inst-card--active': card.enabled,
                                        'inst-card--running': isCardRunning,
                                    })}
                                >
                                    {/* Card Header */}
                                    <div className='inst-card__head'>
                                        <label className='bot-terminal__toggle'>
                                            <input
                                                type='checkbox'
                                                checked={card.enabled}
                                                onChange={e => updateInstantCard(card.id, { enabled: e.target.checked })}
                                            />
                                            <input
                                                className='inst-card__title-input'
                                                value={card.name}
                                                onChange={e => updateInstantCard(card.id, { name: e.target.value })}
                                            />
                                        </label>
                                        <div className='inst-card__head-right'>
                                            {isCardRunning && <span className='inst-card__live'>RUNNING</span>}
                                            {instant_strategies.length > 1 && (
                                                <button
                                                    type='button'
                                                    className='inst-card__del'
                                                    onClick={() => removeInstantStrategy(card.id)}
                                                    title={localize('Remove strategy')}
                                                >
                                                    ×
                                                </button>
                                            )}
                                        </div>
                                    </div>

                                    {/* Volatility Market Group Filter */}
                                    <div className='inst-step__row'>
                                        <div className='inst-pills'>
                                            {(['1s', 'plain', 'all'] as TVolGroup[]).map(g => (
                                                <button
                                                    key={g}
                                                    type='button'
                                                    className={classNames({ active: card.volGroup === g })}
                                                    onClick={() => {
                                                        const list = getMarketsForGroup(g);
                                                        updateInstantCard(card.id, {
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
                                            className='inst-select'
                                            value={cardMarket.symbol}
                                            onChange={e => updateInstantCard(card.id, { symbol: e.target.value })}
                                        >
                                            {cardMarkets.map(m => (
                                                <option key={m.symbol} value={m.symbol}>
                                                    {m.display_name} ({m.symbol})
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    {/* Multi-Condition Sentence Builder */}
                                    <div className='inst-clauses'>
                                        {card.conditions.map((cl, idx) => {
                                            const needsCount = ['last_n_even', 'last_n_odd', 'last_n_gt', 'last_n_lt', 'last_n_eq'].includes(cl.condition);
                                            const needsThreshold = ['last_n_gt', 'last_n_lt', 'last_n_eq'].includes(cl.condition);
                                            return (
                                                <div key={cl.id} className='inst-sentence'>
                                                    <span className='inst-kw'>{idx === 0 ? 'IF' : 'AND'}</span>
                                                    {needsCount && (
                                                        <>
                                                            <span>last</span>
                                                            <select
                                                                value={cl.lookbackCount}
                                                                onChange={e =>
                                                                    updateClauseInCard(card.id, cl.id, {
                                                                        lookbackCount: Number(e.target.value),
                                                                    })
                                                                }
                                                            >
                                                                {[1, 2, 3, 4, 5, 6].map(n => (
                                                                    <option key={n} value={n}>
                                                                        {n} {n === 1 ? 'digit' : 'digits'}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                            <span>{cl.lookbackCount === 1 ? 'is' : 'are'}</span>
                                                        </>
                                                    )}
                                                    <select
                                                        value={cl.condition}
                                                        onChange={e =>
                                                            updateClauseInCard(card.id, cl.id, {
                                                                condition: e.target.value as TInstantCondition,
                                                            })
                                                        }
                                                    >
                                                        <option value='last_n_even'>all EVEN</option>
                                                        <option value='last_n_odd'>all ODD</option>
                                                        <option value='last_n_gt'>greater than (&gt;)</option>
                                                        <option value='last_n_lt'>less than (&lt;)</option>
                                                        <option value='last_n_eq'>equal to (=)</option>
                                                        <option value='dir_rise'>market is RISING</option>
                                                        <option value='dir_fall'>market is FALLING</option>
                                                        <option value='instant'>every tick</option>
                                                    </select>
                                                    {needsThreshold && (
                                                        <select
                                                            value={cl.thresholdDigit}
                                                            onChange={e =>
                                                                updateClauseInCard(card.id, cl.id, {
                                                                    thresholdDigit: Number(e.target.value),
                                                                })
                                                            }
                                                        >
                                                            {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => (
                                                                <option key={d} value={d}>
                                                                    {d}
                                                                </option>
                                                            ))}
                                                        </select>
                                                    )}
                                                    {card.conditions.length > 1 && (
                                                        <button
                                                            type='button'
                                                            className='inst-card__del'
                                                            onClick={() => removeClauseInCard(card.id, cl.id)}
                                                        >
                                                            ×
                                                        </button>
                                                    )}
                                                </div>
                                            );
                                        })}
                                        <div className='inst-sentence'>
                                            <span className='inst-arrow'>→</span>
                                            <span>Buy</span>
                                            <select
                                                value={card.tradeType}
                                                onChange={e => {
                                                    const next = TRADE_TYPE_CATALOG.find(t => t.tradeType === e.target.value);
                                                    if (next) {
                                                        updateInstantCard(card.id, {
                                                            tradeType: next.tradeType,
                                                            contractType: next.contracts[0].value,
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
                                                onChange={e => updateInstantCard(card.id, { contractType: e.target.value })}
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
                                                    onChange={e => updateInstantCard(card.id, { prediction: e.target.value })}
                                                >
                                                    {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => (
                                                        <option key={d} value={String(d)}>
                                                            Pred {d}
                                                        </option>
                                                    ))}
                                                </select>
                                            )}
                                            {card.conditions.length < 4 && (
                                                <button
                                                    type='button'
                                                    className='bot-terminal__link-btn'
                                                    onClick={() => addConditionToCard(card.id)}
                                                >
                                                    + Condition
                                                </button>
                                            )}
                                        </div>
                                    </div>

                                    {/* Compact Risk & Burst Settings */}
                                    <div className='inst-card__grid'>
                                        <label className='bot-terminal__field'>
                                            <span>{localize('Stake')}</span>
                                            <input type='number' min='0.35' step='0.01' placeholder={localize('Required')} value={card.stake} onChange={e => updateInstantCard(card.id, { stake: e.target.value })} />
                                        </label>
                                        <label className='bot-terminal__field'>
                                            <span>{localize('Ticks')}</span>
                                            <input type='number' min='1' max='10' value={card.ticks} onChange={e => updateInstantCard(card.id, { ticks: e.target.value })} />
                                        </label>
                                        <label className='bot-terminal__field'>
                                            <span>{localize('Martingale')}</span>
                                            <input type='number' min='1' step='0.05' placeholder={localize('Optional')} value={card.martingale} onChange={e => updateInstantCard(card.id, { martingale: e.target.value })} />
                                        </label>
                                        <label className='bot-terminal__field'>
                                            <span>{localize('TP')}</span>
                                            <input type='number' min='0' step='0.01' placeholder={localize('Optional')} value={card.takeProfit} onChange={e => updateInstantCard(card.id, { takeProfit: e.target.value })} />
                                        </label>
                                        <label className='bot-terminal__field'>
                                            <span>{localize('SL')}</span>
                                            <input type='number' min='0' step='0.01' placeholder={localize('Optional')} value={card.stopLoss} onChange={e => updateInstantCard(card.id, { stopLoss: e.target.value })} />
                                        </label>
                                        <label className='bot-terminal__field'>
                                            <span>{localize('Burst Runs')}</span>
                                            <input
                                                type='number'
                                                min='1'
                                                max='20'
                                                value={card.burstRuns}
                                                onChange={e => updateInstantCard(card.id, { burstRuns: Math.max(1, Number(e.target.value) || 1) })}
                                            />
                                        </label>
                                        <label className='bot-terminal__field'>
                                            <span>{localize('Re-analyze (s)')}</span>
                                            <input
                                                type='number'
                                                min='0'
                                                max='300'
                                                value={card.reanalyzePauseSec}
                                                onChange={e => updateInstantCard(card.id, { reanalyzePauseSec: Math.max(0, Number(e.target.value) || 0) })}
                                            />
                                        </label>
                                    </div>

                                    <div className='bot-terminal__rule-preview'>
                                        <span className='bot-terminal__tag bot-terminal__tag--trade'>{localize('RULE')}</span>
                                        <strong>{describeInstantRule(params)}</strong>
                                    </div>

                                    {/* Direct Card Actions */}
                                    <div className='bot-terminal__actions'>
                                        {isCardRunning ? (
                                            <button type='button' className='bot-terminal__btn bot-terminal__btn--stop' onClick={handleStopClick}>
                                                {localize('Stop')}
                                            </button>
                                        ) : (
                                            <button
                                                type='button'
                                                className='bot-terminal__btn bot-terminal__btn--run'
                                                disabled={blockly_store.is_loading}
                                                onClick={() => handleRunSingleInstant(card)}
                                            >
                                                {localize('Run Directly')}
                                            </button>
                                        )}
                                        <button
                                            type='button'
                                            className='bot-terminal__btn bot-terminal__btn--secondary'
                                            onClick={() => {
                                                const xml = generateInstantStrategyXml(params);
                                                handleEditInBuilder(xml, params.name);
                                            }}
                                        >
                                            {localize('Edit in Builder')}
                                        </button>
                                        <button
                                            type='button'
                                            className='bot-terminal__btn bot-terminal__btn--secondary'
                                            onClick={() => {
                                                const xml = generateInstantStrategyXml(params);
                                                downloadXmlFile(xml, params.name);
                                                logTerm(`Saved "${params.name}.xml".`, 'ok');
                                            }}
                                        >
                                            {localize('Save .xml')}
                                        </button>
                                    </div>
                                </section>
                            );
                        })}
                    </div>
                </div>
            )}

            {/* VIEW 3: RUNNER & MANUAL CONFIGS (Balanced 2-col desktop grid with Circles) */}
            {view_tab === 'runner' && (
                <div className={classNames('runner-grid', { 'runner-grid--single': !show_inline_circles })}>
                    <div className='runner-grid__main'>
                        {/* Upload + Saved Presets */}
                        <section className='bot-terminal__upload-row'>
                            <div
                                className={classNames('bot-terminal__dropzone', {
                                    'bot-terminal__dropzone--dragging': is_dragging,
                                    'bot-terminal__dropzone--disabled': is_busy,
                                })}
                                onDragOver={e => {
                                    e.preventDefault();
                                    if (!is_busy) setIsDragging(true);
                                }}
                                onDragLeave={() => setIsDragging(false)}
                                onDrop={e => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setIsDragging(false);
                                    uploadStrategy(e.dataTransfer.files?.[0]);
                                }}
                                onClick={() => !is_busy && file_input_ref.current?.click()}
                                role='button'
                                tabIndex={0}
                            >
                                <input
                                    ref={file_input_ref}
                                    type='file'
                                    accept='.xml,application/xml,text/xml'
                                    hidden
                                    onChange={e => {
                                        uploadStrategy(e.target.files?.[0]);
                                        e.target.value = '';
                                    }}
                                />
                                <div className='bot-terminal__dropzone-main'>
                                    <span className='bot-terminal__dropzone-label'>
                                        {is_uploading
                                            ? localize('Reading strategy configs...')
                                            : localize('Drop .xml strategy here or click to load')}
                                    </span>
                                    <span className='bot-terminal__dropzone-file'>
                                        {localize('Loaded')}: <strong>{strategy_name || save_modal.bot_name || localize('None')}</strong>
                                        {parsed_meta && ` · ${parsed_meta.symbol} · ${parsed_meta.analysis.tradeTypeLabel}`}
                                    </span>
                                </div>
                            </div>

                            {presets.length > 0 && (
                                <div className='bot-terminal__presets'>
                                    <span className='bot-terminal__presets-label'>{localize('Saved')}:</span>
                                    {presets.map(p => (
                                        <span key={p.id} className='bot-terminal__preset-chip'>
                                            <button type='button' onClick={() => loadPreset(p)}>
                                                {p.name}
                                            </button>
                                            <button type='button' className='del' onClick={() => deletePreset(p.id)}>
                                                ×
                                            </button>
                                        </span>
                                    ))}
                                </div>
                            )}
                        </section>

                        {/* Manual & Auto-Read Config Grid */}
                        <section className='bot-terminal__panel'>
                            <div className='bot-terminal__config-grid'>
                                <label className='bot-terminal__field'>
                                    <span>{localize('Market')}</span>
                                    <select value={config.symbol} onChange={e => setConfig(prev => ({ ...prev, symbol: e.target.value }))} disabled={scan_all_vols}>
                                        {market_options.map(m => (
                                            <option key={m.symbol} value={m.symbol}>
                                                {m.display_name} ({m.symbol})
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <label className='bot-terminal__field'>
                                    <span>{localize('Trade Type')}</span>
                                    <select
                                        value={config.tradeType}
                                        onChange={e => {
                                            const item = TRADE_TYPE_CATALOG.find(t => t.tradeType === e.target.value);
                                            if (item) {
                                                setConfig(prev => ({
                                                    ...prev,
                                                    tradeTypeCategory: item.category,
                                                    tradeType: item.tradeType,
                                                    contractType: item.contracts[0].value,
                                                }));
                                            }
                                        }}
                                    >
                                        {TRADE_TYPE_CATALOG.map(t => (
                                            <option key={t.tradeType} value={t.tradeType}>
                                                {t.label}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <label className='bot-terminal__field'>
                                    <span>{localize('Contract Type')}</span>
                                    <select value={config.contractType} onChange={e => setConfig(prev => ({ ...prev, contractType: e.target.value }))}>
                                        {selected_tt_item.contracts.map(c => (
                                            <option key={c.value} value={c.value}>
                                                {c.label}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                {selected_tt_item.needsPrediction && (
                                    <label className='bot-terminal__field'>
                                        <span>{localize('Prediction')} {parsed_meta?.detected.prediction && <em>XML</em>}</span>
                                        <input type='number' min='0' max='9' step='1' placeholder='0–9' value={config.prediction} onChange={e => setConfig(prev => ({ ...prev, prediction: e.target.value }))} />
                                    </label>
                                )}
                                {selected_tt_item.needsBarrier && (
                                    <label className='bot-terminal__field'>
                                        <span>{localize('Barrier')} {parsed_meta?.detected.barrier && <em>XML</em>}</span>
                                        <input type='text' placeholder='+0.1' value={config.barrier || ''} onChange={e => setConfig(prev => ({ ...prev, barrier: e.target.value }))} />
                                    </label>
                                )}
                                <label className='bot-terminal__field'>
                                    <span>{localize('Stake')} {parsed_meta?.detected.stake && <em>XML</em>}</span>
                                    <input type='number' min='0.35' step='0.01' placeholder={localize('Required')} value={config.stake} aria-invalid={Boolean(stakeValidationError)} aria-describedby={stakeValidationError ? 'terminal-stake-error' : undefined} onChange={e => setConfig(prev => ({ ...prev, stake: e.target.value }))} />
                                    {stakeValidationError && <small id='terminal-stake-error' className='bot-terminal__stake-error'>{localize(stakeValidationError)}</small>}
                                </label>
                                <label className='bot-terminal__field'>
                                    <span>{localize('Ticks / Duration')} {parsed_meta?.detected.duration && <em>XML</em>}</span>
                                    <div className='bot-terminal__duration-pair'>
                                        <input type='number' min='1' step='1' placeholder='1' value={config.duration} onChange={e => setConfig(prev => ({ ...prev, duration: e.target.value }))} />
                                        <select value={config.durationUnit} onChange={e => setConfig(prev => ({ ...prev, durationUnit: e.target.value }))}>
                                            <option value='t'>t</option>
                                            <option value='s'>s</option>
                                            <option value='m'>m</option>
                                            <option value='h'>h</option>
                                            <option value='d'>d</option>
                                        </select>
                                    </div>
                                </label>
                                <label className='bot-terminal__field'>
                                    <span>{localize('Take Profit (TP)')} {parsed_meta?.detected.takeProfit ? <em>XML</em> : <em className='guard'>GUARD</em>}</span>
                                    <input type='number' min='0' step='0.01' placeholder={localize('Optional')} value={config.takeProfit} onChange={e => setConfig(prev => ({ ...prev, takeProfit: e.target.value }))} />
                                </label>
                                <label className='bot-terminal__field'>
                                    <span>{localize('Stop Loss (SL)')} {parsed_meta?.detected.stopLoss ? <em>XML</em> : <em className='guard'>GUARD</em>}</span>
                                    <input type='number' min='0' step='0.01' placeholder={localize('Optional')} value={config.stopLoss} onChange={e => setConfig(prev => ({ ...prev, stopLoss: e.target.value }))} />
                                </label>
                                <label className='bot-terminal__field'>
                                    <span>{localize('Martingale')} {parsed_meta?.detected.martingale && <em>XML</em>}</span>
                                    <input type='number' min='1' step='0.05' placeholder={localize('Optional')} value={config.martingale} onChange={e => setConfig(prev => ({ ...prev, martingale: e.target.value }))} />
                                </label>
                            </div>

                            {parsed_meta && (
                                <div className='bot-terminal__analysis'>
                                    <div className='bot-terminal__analysis-head'>
                                        <strong>{localize('Bot Analysis Summary')}</strong>
                                        <span className='bot-terminal__analysis-badge'>{parsed_meta.analysis.tradeTypeLabel}</span>
                                        {selected_tt_item.needsPrediction && (parsed_meta.prediction !== '' || config.prediction !== '') && (
                                            <span className='bot-terminal__analysis-badge bot-terminal__analysis-badge--pred'>
                                                {localize('Pred')}: {config.prediction !== '' ? config.prediction : parsed_meta.prediction}
                                            </span>
                                        )}
                                        <span className='bot-terminal__analysis-count'>{parsed_meta.analysis.totalBlocks} {localize('blocks')}</span>
                                    </div>
                                    <p className='bot-terminal__analysis-text'>{parsed_meta.analysis.summaryText}</p>
                                    <div className='bot-terminal__analysis-tags'>
                                        {parsed_meta.analysis.purchaseContracts.map(c => (
                                            <span key={`p-${c}`} className='bot-terminal__tag bot-terminal__tag--trade'>{c}</span>
                                        ))}
                                        {parsed_meta.analysis.indicators.map(ind => (
                                            <span key={`i-${ind}`} className='bot-terminal__tag bot-terminal__tag--ind'>{ind}</span>
                                        ))}
                                        {parsed_meta.analysis.signals.map(sig => (
                                            <span key={`s-${sig}`} className='bot-terminal__tag'>{sig}</span>
                                        ))}
                                        {parsed_meta.analysis.moneyManagement.map(mm => (
                                            <span key={`m-${mm}`} className='bot-terminal__tag bot-terminal__tag--risk'>{mm}</span>
                                        ))}
                                    </div>
                                </div>
                            )}

                            <div className='bot-terminal__toggles'>
                                <label className='bot-terminal__toggle'>
                                    <input
                                        type='checkbox'
                                        checked={auto_switch_best}
                                        onChange={e => {
                                            const checked = e.target.checked;
                                            setAutoSwitchBest(checked);
                                            if (checked) scanAndPickBestMarket();
                                        }}
                                    />
                                    <span>
                                        {localize('Auto-Switch Best Market')}
                                        {best_market_info ? ` (${best_market_info.market.symbol} · ${best_market_info.edgePct.toFixed(0)}%)` : ''}
                                    </span>
                                </label>
                                <button
                                    type='button'
                                    className='bot-terminal__link-btn'
                                    disabled={is_scanning_best}
                                    onClick={scanAndPickBestMarket}
                                >
                                    {is_scanning_best ? localize('Scanning...') : localize('Scan Best')}
                                </button>
                                <label className='bot-terminal__toggle'>
                                    <input type='checkbox' checked={scan_all_vols} onChange={e => { setScanAllVols(e.target.checked); setMarketIdx(0); }} />
                                    <span>{localize('Scan All Volatilities')} ({vol_markets.length}) <small className='bot-terminal__opt'>{localize('optional')}</small></span>
                                </label>
                                <label className='bot-terminal__toggle'>
                                    <input type='checkbox' checked={alternate_markets} onChange={e => setAlternateMarkets(e.target.checked)} />
                                    <span>{localize('Alternate Markets')} <small className='bot-terminal__opt'>{localize('optional')}</small></span>
                                </label>
                                {(auto_switch_best || scan_all_vols || alternate_markets) && (
                                    <select className='bot-terminal__mini-select' value={alternate_trigger} onChange={e => setAlternateTrigger(e.target.value as TAlternateTrigger)}>
                                        <option value='every_trade'>{localize('Switch every trade')}</option>
                                        <option value='on_loss'>{localize('Switch on loss')}</option>
                                        <option value='after_2_losses'>{localize('Switch after 2 losses')}</option>
                                    </select>
                                )}
                                <label className='bot-terminal__toggle'>
                                    <input
                                        type='checkbox'
                                        checked={hourly_target_enabled}
                                        onChange={e => {
                                            const checked = e.target.checked;
                                            setHourlyTargetEnabled(checked);
                                            if (checked) setShowAdvanced(true);
                                        }}
                                    />
                                    <span>
                                        {localize('Hourly Targets')} ({hourly_target_enabled ? 'ON' : 'OFF'})
                                    </span>
                                </label>
                                <label className='bot-terminal__toggle'>
                                    <input type='checkbox' checked={always_run} onChange={e => setAlwaysRun(e.target.checked)} />
                                    <span>{localize('Always-Run')}</span>
                                </label>
                                <button type='button' className='bot-terminal__link-btn bot-terminal__advanced-btn' onClick={() => setShowAdvanced(prev => !prev)}>
                                    {show_advanced ? localize('Hide Advanced') : localize('Hourly Target & Advanced')}
                                </button>
                            </div>

                            {show_advanced && (
                                <div className='bot-terminal__advanced-grid'>
                                    <label className='bot-terminal__field'>
                                        <span>{localize('Target / Hour')} ({hourly_target_enabled ? 'ON' : 'OFF'})</span>
                                        <input
                                            type='number'
                                            min='0'
                                            step='0.01'
                                            placeholder={localize('Optional')}
                                            value={target_per_hour}
                                            onChange={e => {
                                                const v = e.target.value;
                                                setTargetPerHour(v);
                                                if (v !== '' && Number(v) > 0) setHourlyTargetEnabled(true);
                                            }}
                                        />
                                    </label>
                                    <label className='bot-terminal__field'>
                                        <span>{localize('Window (min)')}</span>
                                        <input type='number' min='1' max='1440' step='1' placeholder='60' value={window_minutes} onChange={e => setWindowMinutes(e.target.value)} />
                                    </label>
                                    <label className='bot-terminal__field'>
                                        <span>{localize('Target / Minute')}</span>
                                        <input type='number' min='0' step='0.01' placeholder={localize('Optional')} value={target_per_min} onChange={e => setTargetPerMin(e.target.value)} />
                                    </label>
                                    <label className='bot-terminal__field'>
                                        <span>{localize('Max Loss Streak')}</span>
                                        <input type='number' min='1' step='1' placeholder={localize('Optional')} value={max_loss_streak} onChange={e => setMaxLossStreak(e.target.value)} />
                                    </label>
                                    <label className='bot-terminal__field'>
                                        <span>{localize('Cooldown (sec)')}</span>
                                        <input type='number' min='0' max='60' step='1' placeholder='1' value={cooldown_sec} onChange={e => setCooldownSec(e.target.value)} />
                                    </label>
                                </div>
                            )}

                            {/* Optional Smart Entry Trigger Engine (synced two-way with Terminal config) */}
                            <SmartEntryPanel
                                value={smart_entry}
                                onChange={setSmartEntry}
                                evaluation={smart_entry_eval}
                                syncedTrade={{
                                    symbol: config.symbol,
                                    tradeType: config.tradeType,
                                    contractType: config.contractType,
                                    prediction: config.prediction,
                                }}
                                onSyncTradePatch={p => {
                                    setConfig(prev => ({
                                        ...prev,
                                        ...(p.contractType ? { contractType: p.contractType } : {}),
                                        ...(p.prediction !== undefined ? { prediction: p.prediction } : {}),
                                    }));
                                }}
                                title={localize('Smart Entry Trigger (Optional)')}
                                compact
                            />

                            <div className='bot-terminal__actions'>
                                {!run_panel.is_stop_button_visible && !is_auto_armed ? (
                                    <button type='button' className='bot-terminal__btn bot-terminal__btn--run' disabled={blockly_store.is_loading || is_uploading} onClick={handleRunClick}>
                                        {localize('Run Here')}
                                    </button>
                                ) : (
                                    <button type='button' className='bot-terminal__btn bot-terminal__btn--stop' disabled={run_panel.is_stop_button_disabled && !is_switching} onClick={handleStopClick}>
                                        {localize('Stop Bot')}
                                    </button>
                                )}
                                <button type='button' className='bot-terminal__btn bot-terminal__btn--secondary' onClick={handleDownloadXml} disabled={!raw_xml}>
                                    {localize('Save .xml')}
                                </button>
                                <button type='button' className='bot-terminal__btn bot-terminal__btn--secondary' onClick={handleSavePreset} disabled={!raw_xml}>
                                    {localize('Save Preset')}
                                </button>
                                <button type='button' className='bot-terminal__btn bot-terminal__btn--secondary' disabled={run_panel.is_clear_stat_disabled} onClick={() => run_panel.onClearStatClick()}>
                                    {localize('Reset')}
                                </button>
                                <button type='button' className='bot-terminal__link-btn bot-terminal__advanced-btn' onClick={() => setShowInlineCircles(prev => !prev)}>
                                    {show_inline_circles ? localize('Hide Circles') : localize('Show Circles')}
                                </button>
                            </div>
                        </section>
                    </div>

                    {show_inline_circles && (
                        <section className='bot-terminal__panel bot-terminal__panel--circles'>
                            <DigitCirclesAnalysis
                                symbol={config.symbol}
                                selectedPrediction={config.prediction}
                                tradeType={config.tradeType}
                                contractType={config.contractType}
                                onSelectDigit={d => {
                                    setConfig(prev => ({ ...prev, prediction: String(d) }));
                                    botNotification(localize('Prediction set to {{d}}', { d }));
                                }}
                            />
                        </section>
                    )}
                </div>
            )}

            {/* KPI Summary Cards */}
            <section className='bot-terminal__metrics'>
                <div className='bot-terminal__card'>
                    <span>{localize('Net Profit / Loss')}</span>
                    <strong className={classNames({ 'is-pos': total_profit > 0, 'is-neg': total_profit < 0 })}>
                        {showMoney(total_profit, currency, true)}
                    </strong>
                </div>
                <div className='bot-terminal__card'>
                    <span>{localize('Win Rate')}</span>
                    <strong>{win_rate.toFixed(1)}%</strong>
                </div>
                <div className='bot-terminal__card'>
                    <span>{localize('Runs (W / L)')}</span>
                    <strong>{stats.number_of_runs} ({stats.won_contracts} / {stats.lost_contracts})</strong>
                </div>
                <div className='bot-terminal__card'>
                    <span>{localize('Active Market')}</span>
                    <strong>{current_market.symbol}</strong>
                </div>
                <div className='bot-terminal__card'>
                    <span>{localize('Total Stake')}</span>
                    <strong>{showMoney(stats.total_stake, currency)}</strong>
                </div>
            </section>

            {/* Open Contract Strip */}
            {show_open_contract && (
                <section className='bot-terminal__open-contract'>
                    <div className='bot-terminal__open-contract-info'>
                        <span className='bot-terminal__open-badge'>{localize('OPEN')}</span>
                        <span>{open_contract.contract_type}</span>
                        <span>{showMoney(open_contract.buy_price, currency)}</span>
                        {open_contract.entry_spot && <span>Entry: {open_contract.entry_spot}</span>}
                        {open_contract.current_spot && <span>Spot: {open_contract.current_spot}</span>}
                        <strong className={classNames({ 'is-pos': open_profit > 0, 'is-neg': open_profit < 0 })}>
                            {showMoney(open_profit, currency, true)}
                        </strong>
                    </div>
                    {open_contract.is_valid_to_sell && (
                        <button type='button' className='bot-terminal__btn bot-terminal__btn--stop' disabled={run_panel.is_sell_requested} onClick={() => run_panel.onClickSell()}>
                            {run_panel.is_sell_requested ? localize('Selling...') : localize('Sell at Market')}
                        </button>
                    )}
                </section>
            )}

            {/* Capped Console */}
            <section className='bot-terminal__console'>
                <div className='bot-terminal__console-tabs'>
                    <button type='button' className={classNames({ active: active_feed === 'feed' })} onClick={() => setActiveFeed('feed')}>
                        {localize('Live Feed')}
                    </button>
                    <button type='button' className={classNames({ active: active_feed === 'trades' })} onClick={() => setActiveFeed('trades')}>
                        {localize('Trades')} ({visible_trades.length})
                    </button>
                    <button type='button' className={classNames({ active: active_feed === 'errors' })} onClick={() => setActiveFeed('errors')}>
                        {localize('Errors')}
                    </button>
                    <span className='bot-terminal__console-hint'>{localize('Capped at 100 rows for smooth runs')}</span>
                </div>

                <div className='bot-terminal__console-body'>
                    {active_feed === 'trades' ? (
                        visible_trades.length === 0 ? (
                            <div className='bot-terminal__empty'>{localize('No trades executed yet.')}</div>
                        ) : (
                            <table className='bot-terminal__table'>
                                <thead>
                                    <tr>
                                        <th>{localize('Time')}</th>
                                        <th>{localize('Market')}</th>
                                        <th>{localize('Type')}</th>
                                        <th>{localize('Entry')}</th>
                                        <th>{localize('Exit')}</th>
                                        <th>{localize('Stake')}</th>
                                        <th>{localize('P/L')}</th>
                                        <th>{localize('Status')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {visible_trades.map((trx, idx) => {
                                        const c = trx.data;
                                        const pnl = Number(c.profit) || 0;
                                        const key = c.contract_id || c.transaction_ids?.buy || idx;
                                        return (
                                            <tr key={key}>
                                                <td>{c.date_start?.split(' ')[1] || '--'}</td>
                                                <td>{c.underlying_symbol || c.underlying || '--'}</td>
                                                <td>{c.contract_type || '--'}</td>
                                                <td>{c.entry_tick ?? '--'}</td>
                                                <td>{c.exit_tick ?? '--'}</td>
                                                <td>{showMoney(c.buy_price || 0, currency)}</td>
                                                <td className={classNames({ 'is-pos': pnl > 0, 'is-neg': pnl < 0 })}>
                                                    {c.is_completed ? showMoney(pnl, currency, true) : '--'}
                                                </td>
                                                <td className={pnl > 0 ? 'is-pos' : pnl < 0 ? 'is-neg' : ''}>
                                                    {c.is_completed ? (pnl > 0 ? 'WON' : 'LOST') : 'OPEN'}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        )
                    ) : visible_logs.length === 0 ? (
                        <div className='bot-terminal__empty'>
                            {active_feed === 'errors'
                                ? localize('No errors recorded.')
                                : localize('Load a strategy XML, import from Bot Builder, or activate Instant Strategies.')}
                        </div>
                    ) : (
                        visible_logs.map(item => (
                            <div key={item.id} className={classNames('bot-terminal__log', `bot-terminal__log--${item.tone}`)}>
                                <span className='bot-terminal__log-time'>{item.time}</span>
                                <span className='bot-terminal__log-type'>{item.type}</span>
                                <span className='bot-terminal__log-msg'>{item.msg}</span>
                            </div>
                        ))
                    )}
                </div>
            </section>
        </div>
    );
});

export default Terminal;
