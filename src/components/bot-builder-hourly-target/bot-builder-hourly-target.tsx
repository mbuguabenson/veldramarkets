// @ts-nocheck — integrates with MobX stores and draggable panel helper
import React from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { botNotification } from '@/components/bot-notification/bot-notification';
import { emitTradeTargetResult } from '@/components/trade-target-modal';
import { DBOT_TABS } from '@/constants/bot-contents';
import { observer as globalObserver } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { formatCountdown, getRealClockWindow, useRealClockWindow } from '@/utils/clock-window';
import { RUN_SYNC_EVENTS, setRunSyncStatus } from '@/utils/run-sync';
import { formatDisplayMoney, useDisplayCurrency } from '@/utils/usd-kes-rate';
import { useDraggablePanel } from '@/utils/use-draggable-panel';
import '@/utils/draggable-panel.scss';
import { localize } from '@deriv-com/translations';
import './bot-builder-hourly-target.scss';

export const BOT_BUILDER_HOURLY_TARGET_TOGGLE_EVENT = 'veldra.bot_builder.toggle_hourly_target';
const STORAGE_KEY = 'veldra_bb_hourly_target_v1';

type THourlyTargetSettings = {
    enabled: boolean;
    target: string;
    windowMinutes: string;
    autoResume: boolean;
};

const loadSettings = (): THourlyTargetSettings => {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return { enabled: false, target: '', windowMinutes: '60', autoResume: true };
        const parsed = JSON.parse(raw);
        return {
            enabled: Boolean(parsed?.enabled),
            target: typeof parsed?.target === 'string' ? parsed.target : String(parsed?.target ?? ''),
            windowMinutes: typeof parsed?.windowMinutes === 'string' ? parsed.windowMinutes : '60',
            autoResume: typeof parsed?.autoResume === 'boolean' ? parsed.autoResume : true,
        };
    } catch {
        return { enabled: false, target: '', windowMinutes: '60', autoResume: true };
    }
};

const BotBuilderHourlyTarget = observer(() => {
    const { dashboard, run_panel, transactions, client } = useStore();
    const { displayCurrency, rate: usdKesRate } = useDisplayCurrency();
    const showMoney = React.useCallback(
        (amount: number | string, base = 'USD', signed = false) =>
            formatDisplayMoney(amount, base, displayCurrency, usdKesRate, signed),
        [displayCurrency, usdKesRate]
    );

    const [isOpen, setIsOpen] = React.useState(false);
    const [settings, setSettings] = React.useState<THourlyTargetSettings>(loadSettings);
    const [windowProfit, setWindowProfit] = React.useState(0);
    const [isPausedForWindow, setIsPausedForWindow] = React.useState(false);
    const [pauseReason, setPauseReason] = React.useState('');

    const clockWin = useRealClockWindow(settings.windowMinutes);
    const lastWindowKeyRef = React.useRef(clockWin.windowKey);
    const windowProfitRef = React.useRef(0);
    const pausedRef = React.useRef(false);
    const processedIdsRef = React.useRef<Set<string>>(new Set());

    const drag = useDraggablePanel({
        storageKey: 'veldra_bb_hourly_pos_v1',
        defaultPos: () => ({
            x: typeof window !== 'undefined' ? Math.max(12, Math.min(280, window.innerWidth - 360)) : 240,
            y: 110,
        }),
        defaultSize: () => ({
            width: typeof window !== 'undefined' ? Math.min(340, window.innerWidth - 20) : 320,
            height: 290,
        }),
        minWidth: 250,
        minHeight: 190,
    });

    React.useEffect(() => {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
        } catch {
            // ignore storage errors
        }
    }, [settings]);

    React.useEffect(() => {
        const onToggle = () => {
            setIsOpen(prev => {
                const next = !prev;
                if (next) drag.setIsMinimized(false);
                return next;
            });
        };
        globalObserver.register(BOT_BUILDER_HOURLY_TARGET_TOGGLE_EVENT, onToggle);
        return () => globalObserver.unregister(BOT_BUILDER_HOURLY_TARGET_TOGGLE_EVENT, onToggle);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Clear pause banner on global stop
    React.useEffect(() => {
        const onStopAll = () => {
            pausedRef.current = false;
            setIsPausedForWindow(false);
            setPauseReason('');
        };
        globalObserver.register(RUN_SYNC_EVENTS.STOP_ALL, onStopAll);
        return () => globalObserver.unregister(RUN_SYNC_EVENTS.STOP_ALL, onStopAll);
    }, []);

    const resumeNow = React.useCallback(async () => {
        pausedRef.current = false;
        setIsPausedForWindow(false);
        setPauseReason('');
        if (!client.is_logged_in) return;
        if (run_panel.is_running && run_panel.is_paused) {
            run_panel.onResumeButtonClick?.();
            setRunSyncStatus({ active: true, isPaused: false, source: 'bot_builder', label: localize('Running') });
        } else if (!run_panel.is_running) {
            setRunSyncStatus({ active: true, isPaused: false, source: 'bot_builder', label: localize('Running') });
            await run_panel.onRunButtonClick();
        }
    }, [client.is_logged_in, run_panel]);

    // Real-clock window rollover & auto-resume
    React.useEffect(() => {
        if (clockWin.windowKey === lastWindowKeyRef.current) return;
        lastWindowKeyRef.current = clockWin.windowKey;
        windowProfitRef.current = 0;
        setWindowProfit(0);
        if (pausedRef.current && settings.autoResume && settings.enabled) {
            botNotification(
                localize('New window {{s}}–{{e}} started — resuming bot!', {
                    s: clockWin.startLabel,
                    e: clockWin.endLabel,
                })
            );
            resumeNow();
        }
    }, [clockWin.windowKey, clockWin.startLabel, clockWin.endLabel, settings.autoResume, settings.enabled, resumeNow]);

    // Track completed Bot Builder transactions against the hourly window target
    const currency = client.currency || 'USD';
    const stats = transactions.statistics;
    React.useEffect(() => {
        const list = transactions.transactions || [];
        let delta = 0;
        for (const trx of list) {
            if (trx.type !== 'contract' || typeof trx.data !== 'object' || !trx.data) continue;
            const c = trx.data;
            if (!c.is_completed) continue;
            const id = String(c.contract_id || c.transaction_ids?.buy || '');
            if (!id || processedIdsRef.current.has(id)) continue;
            processedIdsRef.current.add(id);
            delta += Number(c.profit) || 0;
        }
        if (delta === 0) return;

        windowProfitRef.current += delta;
        setWindowProfit(windowProfitRef.current);

        if (dashboard.active_tab !== DBOT_TABS.BOT_BUILDER) return;
        if (!settings.enabled || pausedRef.current) return;
        const targetNum = Number(settings.target);
        if (settings.target === '' || !Number.isFinite(targetNum) || targetNum <= 0) return;

        if (windowProfitRef.current >= targetNum && (run_panel.is_running || run_panel.has_open_contract)) {
            const winNow = getRealClockWindow(Date.now(), Number(settings.windowMinutes) || 60);
            pausedRef.current = true;
            setIsPausedForWindow(true);
            setPauseReason(
                localize('Target hit ({{p}} / {{t}}) — pauses until {{e}}', {
                    p: showMoney(windowProfitRef.current, currency, true),
                    t: showMoney(targetNum, currency),
                    e: winNow.endLabel,
                })
            );
            run_panel.onPauseButtonClick?.();
            setRunSyncStatus({
                active: true,
                isPaused: true,
                source: 'bot_builder',
                label: `Paused · Until ${winNow.endLabel}`,
            });
            emitTradeTargetResult({
                type: 'tp',
                profit: windowProfitRef.current,
                currency,
                target: targetNum,
                reason: `Hourly target hit for ${winNow.startLabel}–${winNow.endLabel}! Pauses until ${winNow.endLabel}.`,
                runs: stats.number_of_runs,
                wins: stats.won_contracts,
                losses: stats.lost_contracts,
            });
        }
    }, [
        transactions.transactions,
        transactions.transactions.length,
        dashboard.active_tab,
        settings.enabled,
        settings.target,
        settings.windowMinutes,
        currency,
        run_panel,
        showMoney,
        stats.lost_contracts,
        stats.number_of_runs,
        stats.won_contracts,
    ]);

    if (dashboard.active_tab !== DBOT_TABS.BOT_BUILDER || !isOpen) return null;

    const targetNum = Number(settings.target);
    const hasTarget = settings.enabled && settings.target !== '' && Number.isFinite(targetNum) && targetNum > 0;
    const progressPct = hasTarget ? Math.min(100, Math.max(0, (windowProfit / targetNum) * 100)) : 0;

    if (drag.isMinimized) {
        return (
            <aside
                ref={drag.panelRef as React.RefObject<HTMLElement>}
                style={drag.style}
                className={classNames('bb-hourly-pill', {
                    'is-on': settings.enabled,
                    'is-paused': isPausedForWindow,
                })}
                {...drag.dragHandleProps}
            >
                <span className='bb-drag-grip' aria-hidden='true'>⋮⋮</span>
                <span className='bb-hourly-pill__label'>
                    {localize('Hourly')}: {showMoney(windowProfit, currency, true)}
                    {hasTarget ? ` / ${showMoney(targetNum, currency)}` : ''}
                </span>
                <button type='button' onClick={() => drag.setIsMinimized(false)} aria-label={localize('Expand')}>
                    □
                </button>
                <button type='button' onClick={() => setIsOpen(false)} aria-label={localize('Close')}>
                    ×
                </button>
            </aside>
        );
    }

    return (
        <aside
            ref={drag.panelRef as React.RefObject<HTMLElement>}
            style={drag.style}
            className={classNames('bb-hourly-card', { 'is-on': settings.enabled })}
        >
            <div className='bb-hourly-card__head' {...drag.dragHandleProps}>
                <div className='bb-hourly-card__title'>
                    <span className='bb-drag-grip' aria-hidden='true'>⋮⋮</span>
                    <strong>{localize('Hourly Target')}</strong>
                </div>
                <div className='bb-hourly-card__head-btns'>
                    <button type='button' onClick={() => drag.setIsMinimized(true)} aria-label={localize('Minimize')}>
                        −
                    </button>
                    <button type='button' onClick={() => setIsOpen(false)} aria-label={localize('Close')}>
                        ×
                    </button>
                </div>
            </div>

            <div className='bb-hourly-card__body'>
                <div className='bb-hourly-clock'>
                    <span>
                        {clockWin.startLabel}–{clockWin.endLabel}
                    </span>
                    <strong>{formatCountdown(clockWin.remainingSec)}</strong>
                </div>

                <label className='bb-hourly-toggle'>
                    <input
                        type='checkbox'
                        checked={settings.enabled}
                        onChange={e => setSettings(prev => ({ ...prev, enabled: e.target.checked }))}
                    />
                    <span>{localize('Enable Hourly Target')}</span>
                </label>

                <div className='bb-hourly-grid'>
                    <label className='bb-hourly-field'>
                        <span>{localize('Target')} ({currency})</span>
                        <input
                            type='number'
                            min='0'
                            step='0.01'
                            placeholder='10.00'
                            value={settings.target}
                            onChange={e => {
                                const v = e.target.value;
                                setSettings(prev => ({
                                    ...prev,
                                    target: v,
                                    enabled: v !== '' && Number(v) > 0 ? true : prev.enabled,
                                }));
                            }}
                        />
                    </label>
                    <label className='bb-hourly-field'>
                        <span>{localize('Window (min)')}</span>
                        <input
                            type='number'
                            min='1'
                            max='1440'
                            step='1'
                            value={settings.windowMinutes}
                            onChange={e => setSettings(prev => ({ ...prev, windowMinutes: e.target.value }))}
                        />
                    </label>
                </div>

                <label className='bb-hourly-toggle'>
                    <input
                        type='checkbox'
                        checked={settings.autoResume}
                        onChange={e => setSettings(prev => ({ ...prev, autoResume: e.target.checked }))}
                    />
                    <span>{localize('Auto-resume next window')}</span>
                </label>

                <div className='bb-hourly-meter'>
                    <div className='bb-hourly-meter__row'>
                        <span>{localize('Window P/L')}</span>
                        <strong className={classNames({ 'is-pos': windowProfit > 0, 'is-neg': windowProfit < 0 })}>
                            {showMoney(windowProfit, currency, true)}
                            {hasTarget ? ` / ${showMoney(targetNum, currency)}` : ''}
                        </strong>
                    </div>
                    <div className='bb-hourly-progress'>
                        <i style={{ width: `${progressPct}%` }} />
                    </div>
                </div>

                {isPausedForWindow && (
                    <div className='bb-hourly-paused'>
                        <span>{pauseReason}</span>
                        <div className='bb-hourly-paused__actions'>
                            <button type='button' className='is-resume' onClick={resumeNow}>
                                {localize('Resume Now')}
                            </button>
                            <button
                                type='button'
                                className='is-stop'
                                onClick={() => {
                                    pausedRef.current = false;
                                    setIsPausedForWindow(false);
                                    setPauseReason('');
                                    run_panel.stopBot();
                                }}
                            >
                                {localize('Stop')}
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </aside>
    );
});

export default BotBuilderHourlyTarget;
