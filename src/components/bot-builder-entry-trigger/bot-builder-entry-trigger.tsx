// @ts-nocheck — integrates with Blockly workspace and MobX stores
import React from 'react';
import { observer } from 'mobx-react-lite';
import { botNotification } from '@/components/bot-notification/bot-notification';
import SmartEntryPanel from '@/components/smart-entry-panel';
import { DBOT_TABS } from '@/constants/bot-contents';
import { observer as globalObserver } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { parseBotConfig, applyBotConfigToXml } from '@/pages/terminal/bot-config-xml';
import { useLiveTickStream } from '@/utils/live-tick-stream';
import { registerTabRunner, RUN_SYNC_EVENTS, setRunSyncStatus } from '@/utils/run-sync';
import { RESIZE_DIRS, useDraggablePanel } from '@/utils/use-draggable-panel';
import '@/utils/draggable-panel.scss';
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
    TTradeContext,
} from '@/utils/smart-entry-engine';
import { localize } from '@deriv-com/translations';
import './bot-builder-entry-trigger.scss';

export const BOT_BUILDER_ENTRY_TOGGLE_EVENT = 'veldra.bot_builder.toggle_entry_panel';
export const BOT_BUILDER_ENTRY_CONFIG_EVENT = 'veldra.bot_builder.entry_config_changed';
export const BOT_BUILDER_ENTRY_USE_EVENT = 'veldra.bot_builder.use_entry_trigger';

const BotBuilderEntryTrigger = observer(() => {
    const { dashboard, run_panel, transactions, client } = useStore();
    const [isOpen, setIsOpen] = React.useState(false);
    const [entryCfg, setEntryCfg] = React.useState<TSmartEntryConfig>(() =>
        loadSmartEntryConfig(SMART_ENTRY_STORAGE_KEYS.BOT_BUILDER)
    );
    const [symbol, setSymbol] = React.useState('R_100');
    const [wsTrade, setWsTrade] = React.useState<TTradeContext>({ symbol: 'R_100' });
    const [isArmed, setIsArmed] = React.useState(false);
    const [burstDone, setBurstDone] = React.useState(0);

    const trackerRef = React.useRef(createEntryTracker());
    const armedRef = React.useRef(false);
    const burstRef = React.useRef(0);
    const processedIdsRef = React.useRef<Set<string>>(new Set());
    const firingRef = React.useRef(false);

    const drag = useDraggablePanel({
        storageKey: 'veldra_bb_entry_pos_v1',
        defaultPos: () => ({
            x: typeof window !== 'undefined' ? Math.max(12, Math.min(260, window.innerWidth - 390)) : 240,
            y: 120,
        }),
        defaultSize: () => ({
            width: typeof window !== 'undefined' ? Math.min(390, window.innerWidth - 20) : 380,
            height: typeof window !== 'undefined' ? Math.min(540, window.innerHeight - 150) : 500,
        }),
        minWidth: 260,
        minHeight: 200,
    });

    armedRef.current = isArmed;

    // Persist config & notify Bot Builder Digits Distribution panel in real time
    React.useEffect(() => {
        saveSmartEntryConfig(SMART_ENTRY_STORAGE_KEYS.BOT_BUILDER, entryCfg);
        globalObserver.emit(BOT_BUILDER_ENTRY_CONFIG_EVENT, entryCfg);
    }, [entryCfg]);

    // Toggle drawer visibility from Bot Builder toolbar button
    React.useEffect(() => {
        const onToggle = () => {
            setIsOpen(prev => {
                const next = !prev;
                if (next) drag.setIsMinimized(false);
                return next;
            });
        };
        const onUseEntry = (payload?: Partial<TSmartEntryConfig>) => {
            if (payload && typeof payload === 'object') {
                setEntryCfg(prev => ({
                    ...prev,
                    ...payload,
                    enabled: true,
                }));
            } else {
                setEntryCfg(prev => ({ ...prev, enabled: true }));
            }
            setIsOpen(true);
            drag.setIsMinimized(false);
        };
        globalObserver.register(BOT_BUILDER_ENTRY_TOGGLE_EVENT, onToggle);
        globalObserver.register(BOT_BUILDER_ENTRY_USE_EVENT, onUseEntry);
        return () => {
            globalObserver.unregister(BOT_BUILDER_ENTRY_TOGGLE_EVENT, onToggle);
            globalObserver.unregister(BOT_BUILDER_ENTRY_USE_EVENT, onUseEntry);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Continuously sync ALL trade parameters (market, tradeType, contractType, prediction) from Bot Builder workspace
    React.useEffect(() => {
        const syncFromWorkspace = () => {
            try {
                const ws = window.Blockly?.derivWorkspace;
                if (!ws) return;
                const blocks = ws.getAllBlocks?.(false) || [];
                const mktBlock = blocks.find(b => b.type === 'trade_definition_market');
                const ttBlock = blocks.find(b => b.type === 'trade_definition_tradetype');
                const ctBlock = blocks.find(b => b.type === 'trade_definition_contracttype');
                const optBlock = blocks.find(b => b.type === 'trade_definition_tradeoptions');

                const sym = mktBlock?.getFieldValue?.('SYMBOL_LIST') || symbol;
                const tradeType = ttBlock?.getFieldValue?.('TRADETYPE_LIST') || '';
                const contractType = ctBlock?.getFieldValue?.('TYPE_LIST') || '';

                let prediction: string | undefined;
                const predInput = optBlock?.getInput?.('PREDICTION');
                const predTarget = predInput?.connection?.targetBlock?.();
                if (predTarget && ['math_number', 'math_number_positive'].includes(predTarget.type)) {
                    prediction = String(predTarget.getFieldValue?.('NUM') ?? '');
                }

                // Fallback to first purchase block contract if TYPE_LIST is 'both'
                let resolvedContract = contractType;
                if (!resolvedContract || resolvedContract.toLowerCase() === 'both') {
                    const purBlock = blocks.find(b => b.type === 'purchase');
                    const purType = purBlock?.getFieldValue?.('PURCHASE_LIST');
                    if (purType) resolvedContract = purType;
                }

                const ctx: TTradeContext = {
                    symbol: sym,
                    tradeType,
                    contractType: resolvedContract,
                    prediction,
                };
                setSymbol(sym);
                setWsTrade(prev =>
                    prev.symbol === ctx.symbol &&
                    prev.tradeType === ctx.tradeType &&
                    prev.contractType === ctx.contractType &&
                    prev.prediction === ctx.prediction
                        ? prev
                        : ctx
                );
                setEntryCfg(prev => syncSmartEntryWithTrade(prev, ctx));
            } catch {
                // ignore
            }
        };
        syncFromWorkspace();
        const id = setInterval(syncFromWorkspace, 1500);
        return () => clearInterval(id);
    }, [dashboard.active_tab, symbol]);

    // Subscribe to shared live tick stream only when panel is open OR armed
    const shouldStream = (isOpen || isArmed) && dashboard.active_tab === DBOT_TABS.BOT_BUILDER;
    const stream = useLiveTickStream(shouldStream ? symbol : '', Math.max(100, entryCfg.sampleWindow));

    const evaluation = React.useMemo(() => {
        if (!entryCfg.enabled || entryCfg.mode === 'off') return null;
        return evaluateSmartEntry(stream.digits, entryCfg, trackerRef.current, wsTrade, stream.prices);
    }, [stream.digits, stream.prices, stream.lastUpdatedAt, entryCfg, wsTrade]);

    const disarm = React.useCallback((reason?: string) => {
        armedRef.current = false;
        setIsArmed(false);
        burstRef.current = 0;
        setBurstDone(0);
        setRunSyncStatus({ active: false, source: null, label: '' });
        if (reason) botNotification(reason);
    }, []);

    // Stop when global stop is broadcast
    React.useEffect(() => {
        const onStopAll = () => disarm();
        globalObserver.register(RUN_SYNC_EVENTS.STOP_ALL, onStopAll);
        return () => globalObserver.unregister(RUN_SYNC_EVENTS.STOP_ALL, onStopAll);
    }, [disarm]);

    const patchWorkspacePredictionAndContract = React.useCallback(
        (contractType: string | null, prediction: number | null) => {
            const ws = window.Blockly?.derivWorkspace;
            if (!ws || !window.Blockly?.Xml) return;
            try {
                const blocks = ws.getAllBlocks?.(false) || [];
                if (contractType) {
                    const ctBlock = blocks.find(b => b.type === 'trade_definition_contracttype');
                    const f = ctBlock?.getField?.('TYPE_LIST');
                    if (f && f.getValue?.() !== contractType) {
                        f.setValue?.(contractType);
                    }
                    blocks
                        .filter(b => b.type === 'purchase')
                        .forEach(pb => {
                            const pf = pb.getField?.('PURCHASE_LIST');
                            if (pf && pf.getValue?.() !== contractType) pf.setValue?.(contractType);
                        });
                }
                if (prediction !== null && Number.isFinite(prediction)) {
                    const optBlock = blocks.find(b => b.type === 'trade_definition_tradeoptions');
                    const predInput = optBlock?.getInput?.('PREDICTION');
                    const target = predInput?.connection?.targetBlock?.();
                    if (target && ['math_number', 'math_number_positive'].includes(target.type)) {
                        target.setFieldValue?.(String(prediction), 'NUM');
                    } else if (ws && optBlock) {
                        const xmlText = window.Blockly.Xml.domToText(window.Blockly.Xml.workspaceToDom(ws));
                        const meta = parseBotConfig(xmlText);
                        if (meta.detected.prediction) {
                            const patched = applyBotConfigToXml(xmlText, {
                                tradeType: meta.tradeType,
                                prediction: String(prediction),
                            });
                            if (patched !== xmlText) {
                                window.Blockly.Events.disable();
                                ws.clear();
                                window.Blockly.Xml.domToWorkspace(window.Blockly.utils.xml.textToDom(patched), ws);
                                window.Blockly.Events.enable();
                            }
                        }
                    }
                }
            } catch {
                // ignore block patch issues
            }
        },
        []
    );

    const startBotNow = React.useCallback(
        async (contractType: string | null, prediction: number | null) => {
            if (firingRef.current || run_panel.is_running || run_panel.has_open_contract) return;
            if (!client.is_logged_in) {
                run_panel.showLoginDialog();
                disarm();
                return;
            }
            firingRef.current = true;
            try {
                // Only patch workspace if the trigger dynamically chose a differ digit; never reset user's parameters!
                const isDynamicDiffer = ['differ_auto', 'differ_wait_rank'].includes(entryCfg.mode);
                if (isDynamicDiffer && (contractType || prediction !== null)) {
                    patchWorkspacePredictionAndContract(contractType, prediction);
                }
                burstRef.current = 0;
                setBurstDone(0);
                setRunSyncStatus({ active: true, source: 'bot_builder', label: localize('Running (Entry Trigger)') });
                await run_panel.onRunButtonClick();
            } finally {
                setTimeout(() => {
                    firingRef.current = false;
                }, 800);
            }
        },
        [client.is_logged_in, disarm, entryCfg.mode, patchWorkspacePredictionAndContract, run_panel]
    );

    // Watch entry condition when armed in Bot Builder (handles start, live differ updates, weak-signal pause & resume)
    React.useEffect(() => {
        if (!isArmed || !entryCfg.enabled || entryCfg.mode === 'off') return;
        if (!evaluation) return;

        // Live dynamic Differ prediction update while running
        if (['differ_auto', 'differ_wait_rank'].includes(entryCfg.mode) && evaluation.tradePrediction !== null) {
            const nextPred = Number(evaluation.tradePrediction);
            const engine = run_panel?.dbot?.interpreter?.bot?.tradeEngine;
            if (engine?.tradeOptions && run_panel.is_running && engine.tradeOptions.prediction !== nextPred) {
                engine.tradeOptions.prediction = nextPred;
                patchWorkspacePredictionAndContract(evaluation.contractType, nextPred);
            }
        }

        // If running & not paused, check per-tick weakening
        if (run_panel.is_running && !run_panel.is_paused) {
            const check = shouldPauseForWeakSignal(stream.digits, stream.prices, entryCfg, wsTrade);
            if (check.pause) {
                run_panel.onPauseButtonClick?.();
                setRunSyncStatus({ active: true, isPaused: true, source: 'bot_builder', label: localize('Paused · Signal Weak') });
                botNotification(localize('Paused: {{r}}', { r: check.reason }));
            }
            return;
        }

        // Resume if paused and signal becomes valid again
        if (run_panel.is_running && run_panel.is_paused && evaluation.ready) {
            run_panel.onResumeButtonClick?.();
            setRunSyncStatus({ active: true, source: 'bot_builder', label: localize('Running (Entry Trigger)') });
            botNotification(localize('Resumed: {{r}}', { r: evaluation.reason }));
            return;
        }

        if (run_panel.is_running || run_panel.has_open_contract) return;
        if (evaluation.ready) {
            botNotification(localize('Entry triggered: {{r}}', { r: evaluation.reason }));
            startBotNow(evaluation.contractType, evaluation.tradePrediction);
        } else {
            setRunSyncStatus({ active: true, source: 'bot_builder', label: localize('Waiting Entry') });
        }
    }, [
        isArmed,
        entryCfg,
        evaluation,
        stream.digits,
        stream.prices,
        stream.lastUpdatedAt,
        wsTrade,
        run_panel,
        startBotNow,
        patchWorkspacePredictionAndContract,
    ]);

    // Pause burst if Even/Odd excluded opposite appears or burst cap reached
    React.useEffect(() => {
        if (!isArmed || entryCfg.mode !== 'even_odd_smart') return;
        const list = transactions.transactions || [];
        let settled = 0;
        for (const trx of list) {
            if (trx.type !== 'contract' || typeof trx.data !== 'object' || !trx.data) continue;
            const c = trx.data;
            if (!c.is_completed) continue;
            const id = String(c.contract_id || c.transaction_ids?.buy || '');
            if (!id || processedIdsRef.current.has(id)) continue;
            processedIdsRef.current.add(id);
            settled += 1;
        }
        if (settled === 0) return;

        burstRef.current += settled;
        setBurstDone(burstRef.current);

        const maxBurst = Math.max(1, entryCfg.eoMaxBurstRuns || 5);
        const oppHit = entryCfg.eoPauseOnOppAppear && shouldPauseEvenOddBurst(stream.digits, entryCfg.eoTarget);
        if ((burstRef.current >= maxBurst || oppHit) && (run_panel.is_running || run_panel.has_open_contract)) {
            run_panel.onStopButtonClick();
            burstRef.current = 0;
            setBurstDone(0);
            setIsArmed(true); // re-arm to wait for next clean setup
            botNotification(
                oppHit
                    ? localize('Paused: opposite digits appeared — re-analyzing...')
                    : localize('Completed {{n}} runs — pausing to re-analyze...', { n: maxBurst })
            );
        }
    }, [transactions.transactions, transactions.transactions.length, isArmed, entryCfg, stream.digits, run_panel]);

    // Only intercept the main Run/Stop button when the user EXPLICITLY armed the Entry Trigger!
    // Without arming, clicking Start/Run on Bot Builder ALWAYS runs immediately (ASAP).
    React.useEffect(() => {
        if (!isArmed) return;
        return registerTabRunner(DBOT_TABS.BOT_BUILDER, {
            run: () => {
                if (!client.is_logged_in) {
                    run_panel.showLoginDialog();
                    return;
                }
                setIsArmed(true);
                setRunSyncStatus({ active: true, source: 'bot_builder', label: localize('Waiting Entry') });
            },
            stop: () => {
                disarm();
                if (run_panel.is_running || run_panel.has_open_contract) run_panel.onStopButtonClick();
            },
            isActive: () => armedRef.current || run_panel.is_running,
        });
    }, [isArmed, client.is_logged_in, disarm, run_panel]);

    if (dashboard.active_tab !== DBOT_TABS.BOT_BUILDER || !isOpen) return null;

    if (drag.isMinimized) {
        return (
            <aside
                ref={drag.panelRef as React.RefObject<HTMLElement>}
                style={drag.style}
                className={`bb-entry-pill${isArmed || run_panel.is_running ? ' is-active' : ''}${drag.isDragging ? ' is-dragging' : ''}`}
                {...drag.dragHandleProps}
                aria-label={localize('Bot Builder Entry Trigger')}
            >
                <span className='bb-drag-grip' aria-hidden='true'>⋮⋮</span>
                <span className='bb-entry-pill__text'>
                    {localize('Entry')} · <b>{symbol}</b>
                </span>
                <span className='bb-entry-pill__digit'>{stream.lastDigit ?? '-'}</span>
                <button
                    type='button'
                    onClick={() => drag.setIsMinimized(false)}
                    title={localize('Expand')}
                    aria-label={localize('Expand')}
                >
                    □
                </button>
                <button
                    type='button'
                    onClick={() => setIsOpen(false)}
                    title={localize('Close')}
                    aria-label={localize('Close')}
                >
                    ×
                </button>
            </aside>
        );
    }

    return (
        <aside
            ref={drag.panelRef as React.RefObject<HTMLElement>}
            style={drag.style}
            className={`bb-entry-drawer${drag.isDragging || drag.isResizing ? ' is-dragging' : ''}`}
        >
            {RESIZE_DIRS.map(dir => (
                <div key={dir} {...drag.getResizeHandleProps(dir)} />
            ))}
            <div className='bb-entry-drawer__scroll'>
            <div className='bb-entry-drawer__head' {...drag.dragHandleProps}>
                <div className='bb-entry-drawer__title-row'>
                    <span className='bb-drag-grip' aria-hidden='true'>⋮⋮</span>
                    <div>
                        <strong>{localize('Bot Builder Entry Trigger')}</strong>
                        <span>
                            {symbol} · {stream.lastQuote} · Digit <b>{stream.lastDigit ?? '-'}</b>
                        </span>
                    </div>
                </div>
                <div className='bb-entry-drawer__head-btns'>
                    <button
                        type='button'
                        onClick={() => drag.setIsMinimized(true)}
                        title={localize('Minimize')}
                        aria-label={localize('Minimize')}
                    >
                        −
                    </button>
                    <button
                        type='button'
                        onClick={() => setIsOpen(false)}
                        title={localize('Close')}
                        aria-label={localize('Close')}
                    >
                        ×
                    </button>
                </div>
            </div>

            <SmartEntryPanel
                value={entryCfg}
                onChange={setEntryCfg}
                evaluation={evaluation}
                syncedTrade={wsTrade}
                onSyncTradePatch={p => {
                    patchWorkspacePredictionAndContract(
                        p.contractType || null,
                        p.prediction !== undefined ? Number(p.prediction) : null
                    );
                }}
                title={localize('Enable Smart Entry Trigger')}
                compact
            />

            <div className='bb-entry-drawer__actions'>
                {!isArmed && !run_panel.is_running ? (
                    <>
                        <button
                            type='button'
                            className='bb-entry-btn bb-entry-btn--now'
                            onClick={async () => {
                                if (!client.is_logged_in) {
                                    run_panel.showLoginDialog();
                                    return;
                                }
                                await run_panel.onRunButtonClick();
                            }}
                        >
                            {localize('Run ASAP')}
                        </button>
                        <button
                            type='button'
                            className='bb-entry-btn bb-entry-btn--run'
                            disabled={!entryCfg.enabled || entryCfg.mode === 'off'}
                            onClick={() => {
                                setIsArmed(true);
                                setRunSyncStatus({ active: true, source: 'bot_builder', label: localize('Waiting Entry') });
                                botNotification(localize('Entry trigger armed on {{s}}', { s: symbol }));
                            }}
                        >
                            {localize('Arm & Auto-Run')}
                        </button>
                    </>
                ) : (
                    <button
                        type='button'
                        className='bb-entry-btn bb-entry-btn--stop'
                        onClick={() => {
                            disarm(localize('Entry trigger stopped.'));
                            if (run_panel.is_running || run_panel.has_open_contract) run_panel.onStopButtonClick();
                        }}
                    >
                        {isArmed && !run_panel.is_running
                            ? localize('Cancel Wait')
                            : `${localize('Stop')} (${burstDone})`}
                    </button>
                )}
            </div>
            </div>
        </aside>
    );
});

export default BotBuilderEntryTrigger;
