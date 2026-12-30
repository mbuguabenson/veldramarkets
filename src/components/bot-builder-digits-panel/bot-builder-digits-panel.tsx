// @ts-nocheck — integrates with Blockly workspace, MobX stores, and live tick stream
import React from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import {
    BOT_BUILDER_ENTRY_CONFIG_EVENT,
    BOT_BUILDER_ENTRY_TOGGLE_EVENT,
    BOT_BUILDER_ENTRY_USE_EVENT,
} from '@/components/bot-builder-entry-trigger/bot-builder-entry-trigger';
import { DBOT_TABS } from '@/constants/bot-contents';
import { observer as globalObserver } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { DEFAULT_VOLATILITY_MARKETS } from '@/pages/terminal/bot-config-xml';
import { useLiveTickStream } from '@/utils/live-tick-stream';
import { RESIZE_DIRS, useDraggablePanel } from '@/utils/use-draggable-panel';
import '@/utils/draggable-panel.scss';
import {
    createEntryTracker,
    evaluateSmartEntry,
    loadSmartEntryConfig,
    SMART_ENTRY_STORAGE_KEYS,
    syncSmartEntryWithTrade,
    TSmartEntryConfig,
    TSmartEntryEvaluation,
    TTradeContext,
} from '@/utils/smart-entry-engine';
import { localize } from '@deriv-com/translations';
import './bot-builder-digits-panel.scss';

export const BOT_BUILDER_DIGITS_TOGGLE_EVENT = 'veldra.bot_builder.toggle_digits_panel';

const STATS_WINDOW_KEY = 'veldra_bb_digits_stats_window_v1';
const DISPLAY_COUNT_KEY = 'veldra_bb_digits_display_count_v1';
const GUIDANCE_ON_KEY = 'veldra_bb_digits_guidance_on_v1';
const DISPLAY_PRESETS = [15, 25, 40];

type TDisplayMode = 'evenodd' | 'overunder' | 'risefall' | 'matchesdiffers' | 'other';
type TColorTone = 'blue' | 'red' | 'green' | 'orange' | 'grey';

const resolveDisplayMode = (tradeType?: string, contractType?: string): TDisplayMode => {
    const tt = (tradeType || '').toLowerCase();
    const ct = (contractType || '').toUpperCase();
    if (tt.includes('evenodd') || ct === 'DIGITEVEN' || ct === 'DIGITODD') return 'evenodd';
    if (tt.includes('overunder') || ct === 'DIGITOVER' || ct === 'DIGITUNDER') return 'overunder';
    if (tt.includes('matchesdiffers') || ct === 'DIGITMATCH' || ct === 'DIGITDIFF') return 'matchesdiffers';
    if (
        tt.includes('callput') ||
        tt.includes('risefall') ||
        ct === 'CALL' ||
        ct === 'PUT' ||
        ct === 'CALLE' ||
        ct === 'PUTE'
    ) {
        return 'risefall';
    }
    return 'other';
};

const getStrategyBadge = (mode: TDisplayMode): string => {
    if (mode === 'evenodd') return 'EVENODD';
    if (mode === 'overunder') return 'OVERUNDER';
    if (mode === 'matchesdiffers') return 'MATCHESDIFFERS';
    if (mode === 'risefall') return 'RISEFALL';
    return 'DIGITS';
};

const getPowerLabel = (pct: number): string => {
    if (pct >= 12) return localize('High power');
    if (pct >= 9.5) return localize('Medium power');
    return localize('Low power');
};

const loadStoredNumber = (key: string, fallback: number, min: number, max: number): number => {
    try {
        const raw = Number(localStorage.getItem(key));
        if (Number.isFinite(raw) && raw >= min && raw <= max) return Math.floor(raw);
    } catch {
        // ignore
    }
    return fallback;
};

const loadStoredBool = (key: string, fallback: boolean): boolean => {
    try {
        const raw = localStorage.getItem(key);
        if (raw === '0' || raw === 'false') return false;
        if (raw === '1' || raw === 'true') return true;
    } catch {
        // ignore
    }
    return fallback;
};

type TStrictGuidance = {
    ready: boolean;
    pillText: string;
    detailText: string;
    statsLabel: string;
    entryDigit: number | null;
};

/**
 * Evaluates entry conditions strictly for the active strategy set in Bot Builder.
 * Never leaks signals from a different strategy (e.g. Differ signals while trading Even/Odd).
 */
const evaluateStrategyOnlyGuidance = (
    displayMode: TDisplayMode,
    wsTrade: TTradeContext,
    allDigits: number[],
    allPrices: number[],
    barrier: number,
    entryCfg: TSmartEntryConfig,
    tracker: ReturnType<typeof createEntryTracker>,
    pcts: number[],
    counts: number[]
): TStrictGuidance => {
    const ct = (wsTrade.contractType || '').toUpperCase();
    const syncedCfg = syncSmartEntryWithTrade(entryCfg, wsTrade);

    if (allDigits.length < 15) {
        return {
            ready: false,
            pillText: `${localize('Collecting ticks')} (${allDigits.length}/15)`,
            detailText: localize('Gathering live tick data for analysis...'),
            statsLabel: `${allDigits.length} ticks`,
            entryDigit: null,
        };
    }

    // 1. EVEN / ODD ONLY
    if (displayMode === 'evenodd') {
        const last15 = allDigits.slice(-15);
        const even15 = last15.filter(d => d % 2 === 0).length;
        const odd15 = 15 - even15;
        const target: 'EVEN' | 'ODD' =
            ct === 'DIGITEVEN'
                ? 'EVEN'
                : ct === 'DIGITODD'
                  ? 'ODD'
                  : even15 >= odd15
                    ? 'EVEN'
                    : 'ODD';

        const eligibleDigits = target === 'EVEN' ? [0, 2, 4, 6, 8] : [1, 3, 5, 7, 9];
        const topDigit = eligibleDigits.reduce(
            (best, d) => (counts[d] > counts[best] ? d : best),
            eligibleDigits[0]
        );
        const power = getPowerLabel(pcts[topDigit]);

        const strictCfg: TSmartEntryConfig = {
            ...syncedCfg,
            enabled: true,
            mode: 'even_odd_smart',
            eoTarget: target,
        };
        const ev: TSmartEntryEvaluation = evaluateSmartEntry(allDigits, strictCfg, tracker, wsTrade);
        const label = target === 'EVEN' ? localize('Even') : localize('Odd');

        return {
            ready: ev.ready,
            pillText: ev.ready
                ? `${localize('READY')} · ${label} · ${localize('top digit')} ${topDigit} · ${power}`
                : `${localize('Waiting')} · ${label} · ${localize('top digit')} ${topDigit} · ${power}`,
            detailText: ev.reason,
            statsLabel: ev.statsLabel,
            entryDigit: topDigit,
        };
    }

    // 2. OVER / UNDER ONLY
    if (displayMode === 'overunder') {
        const last15 = allDigits.slice(-15);
        const over15 = last15.filter(d => d > barrier).length;
        const under15 = last15.filter(d => d < barrier).length;
        const direction: 'OVER' | 'UNDER' =
            ct === 'DIGITOVER'
                ? 'OVER'
                : ct === 'DIGITUNDER'
                  ? 'UNDER'
                  : over15 >= under15
                    ? 'OVER'
                    : 'UNDER';

        const strictCfg: TSmartEntryConfig = {
            ...syncedCfg,
            enabled: true,
            mode: 'over_under_smart',
            ouDirection: direction,
            ouPrediction: barrier,
        };
        const ev = evaluateSmartEntry(allDigits, strictCfg, tracker, {
            ...wsTrade,
            contractType: direction === 'OVER' ? 'DIGITOVER' : 'DIGITUNDER',
            prediction: barrier,
        });
        const topDigit = ev.entryDigit;
        const power = topDigit !== null ? getPowerLabel(pcts[topDigit]) : localize('Low power');
        const dirLabel = direction === 'OVER' ? localize('Over') : localize('Under');

        return {
            ready: ev.ready,
            pillText: ev.ready
                ? `${localize('READY')} · ${dirLabel} ${barrier}${topDigit !== null ? ` · ${localize('entry')} ${topDigit}` : ''} · ${power}`
                : `${localize('Waiting')} · ${dirLabel} ${barrier}${topDigit !== null ? ` · ${localize('top digit')} ${topDigit}` : ''} · ${power}`,
            detailText: ev.reason,
            statsLabel: ev.statsLabel,
            entryDigit: topDigit,
        };
    }

    // 3. MATCHES / DIFFERS ONLY
    if (displayMode === 'matchesdiffers') {
        if (ct === 'DIGITMATCH') {
            const matchPct = pcts[barrier] || 0;
            const power = getPowerLabel(matchPct);
            const sortedDesc = counts
                .map((c, d) => ({ d, c }))
                .sort((a, b) => (b.c !== a.c ? b.c - a.c : a.d - b.d));
            const isTop = sortedDesc.slice(0, 2).some(x => x.d === barrier);
            const lastDigit = allDigits[allDigits.length - 1];
            const ready = isTop && matchPct >= 11 && lastDigit === barrier;
            return {
                ready,
                pillText: ready
                    ? `${localize('READY')} · Match #${barrier} · ${matchPct.toFixed(1)}% · ${power}`
                    : `${localize('Waiting')} · Match #${barrier} · ${matchPct.toFixed(1)}% · ${power}`,
                detailText: ready
                    ? localize('Match #{{d}} is hot ({{p}}%) and just appeared!', {
                          d: barrier,
                          p: matchPct.toFixed(1),
                      })
                    : localize('Waiting for #{{d}} to rank top 2 (≥11%) and appear', { d: barrier }),
                statsLabel: `#${barrier}: ${matchPct.toFixed(1)}% (${counts[barrier]}x)`,
                entryDigit: barrier,
            };
        }

        const differMode = entryCfg.mode === 'differ_wait_rank' ? 'differ_wait_rank' : 'differ_auto';
        const strictCfg: TSmartEntryConfig = {
            ...syncedCfg,
            enabled: true,
            mode: differMode,
        };
        const ev = evaluateSmartEntry(allDigits, strictCfg, tracker, wsTrade);
        const target = ev.entryDigit;
        const pct = target !== null ? pcts[target] : 0;

        return {
            ready: ev.ready,
            pillText: ev.ready
                ? `${localize('READY')} · Differ #${target} (${pct.toFixed(1)}%)`
                : `${localize('Waiting')} · Differ #${target ?? barrier} (${pct.toFixed(1)}%)`,
            detailText: ev.reason,
            statsLabel: ev.statsLabel,
            entryDigit: target,
        };
    }

    // 4. RISE / FALL ONLY (Price momentum, zero digit leakage)
    if (displayMode === 'risefall') {
        const recent = allPrices.slice(-16);
        let rise15 = 0;
        let fall15 = 0;
        const dirs: ('R' | 'F')[] = [];
        for (let i = 1; i < recent.length; i++) {
            if (recent[i] > recent[i - 1]) {
                rise15 += 1;
                dirs.push('R');
            } else if (recent[i] < recent[i - 1]) {
                fall15 += 1;
                dirs.push('F');
            }
        }
        const moves = rise15 + fall15 || 1;
        const risePct = (rise15 / moves) * 100;
        const fallPct = (fall15 / moves) * 100;
        const target: 'RISE' | 'FALL' =
            ct === 'CALL' || ct === 'CALLE'
                ? 'RISE'
                : ct === 'PUT' || ct === 'PUTE'
                  ? 'FALL'
                  : rise15 >= fall15
                    ? 'RISE'
                    : 'FALL';
        const targetCode = target === 'RISE' ? 'R' : 'F';
        const oppCode = target === 'RISE' ? 'F' : 'R';
        const targetPct = target === 'RISE' ? risePct : fallPct;
        const biasOk = targetPct >= 60;
        const lastDir = dirs[dirs.length - 1];
        let prevOppStreak = 0;
        for (let i = dirs.length - 2; i >= 0 && dirs[i] === oppCode; i--) prevOppStreak += 1;
        const reversalReady = lastDir === targetCode && prevOppStreak >= 2;
        const ready = biasOk && reversalReady;
        const dirLabel = target === 'RISE' ? localize('Rise') : localize('Fall');
        const momentum = targetPct >= 65 ? localize('High momentum') : targetPct >= 55 ? localize('Moderate momentum') : localize('Balanced');

        return {
            ready,
            pillText: ready
                ? `${localize('READY')} · ${dirLabel} · ${targetPct.toFixed(0)}% · ${momentum}`
                : `${localize('Waiting')} · ${dirLabel} · ${targetPct.toFixed(0)}% · ${momentum}`,
            detailText: ready
                ? localize('{{dir}} momentum {{p}}% with {{s}}× opposite → reversal!', {
                      dir: dirLabel,
                      p: targetPct.toFixed(0),
                      s: prevOppStreak,
                  })
                : !biasOk
                  ? localize('Need ≥60% {{dir}} bias in last 15 moves (now {{p}}%)', {
                        dir: dirLabel,
                        p: targetPct.toFixed(0),
                    })
                  : localize('Bias confirmed ({{p}}%) — waiting for 2× pullback → {{dir}}', {
                        p: targetPct.toFixed(0),
                        dir: dirLabel,
                    }),
            statsLabel: `R:${rise15} / F:${fall15}`,
            entryDigit: allDigits.length > 0 ? allDigits[allDigits.length - 1] : null,
        };
    }

    // Fallback for generic/other strategy types
    const lastDigit = allDigits[allDigits.length - 1];
    const topDigit = counts.reduce((best, c, d) => (c > counts[best] ? d : best), 0);
    return {
        ready: false,
        pillText: `${localize('Active')} · ${localize('top digit')} ${topDigit} · ${getPowerLabel(pcts[topDigit])}`,
        detailText: localize('Last digit: {{d}} · Select Even/Odd, Over/Under, Rise/Fall, or Matches/Differs for entry signals', {
            d: lastDigit,
        }),
        statsLabel: `${allDigits.length} ticks`,
        entryDigit: topDigit,
    };
};

const BotBuilderDigitsPanel = observer(() => {
    const { dashboard } = useStore();
    const [isOpen, setIsOpen] = React.useState(false);
    const [marketOverride, setMarketOverride] = React.useState<string>('auto');
    const [statsWindow, setStatsWindow] = React.useState<number>(() =>
        loadStoredNumber(STATS_WINDOW_KEY, 120, 15, 1000)
    );
    const [statsInput, setStatsInput] = React.useState<string>(() =>
        String(loadStoredNumber(STATS_WINDOW_KEY, 120, 15, 1000))
    );
    const [displayCount, setDisplayCount] = React.useState<number>(() =>
        loadStoredNumber(DISPLAY_COUNT_KEY, 25, 5, 100)
    );
    const [displayInput, setDisplayInput] = React.useState<string>(() =>
        String(loadStoredNumber(DISPLAY_COUNT_KEY, 25, 5, 100))
    );
    const [guidanceEnabled, setGuidanceEnabled] = React.useState<boolean>(() =>
        loadStoredBool(GUIDANCE_ON_KEY, true)
    );
    const [wsTrade, setWsTrade] = React.useState<TTradeContext>({ symbol: 'R_100', prediction: '5' });
    const [localBarrier, setLocalBarrier] = React.useState<number | null>(null);
    const [entryCfg, setEntryCfg] = React.useState<TSmartEntryConfig>(() =>
        loadSmartEntryConfig(SMART_ENTRY_STORAGE_KEYS.BOT_BUILDER)
    );

    const trackerRef = React.useRef(createEntryTracker());
    const prevWsPredRef = React.useRef<string>('');

    const drag = useDraggablePanel({
        storageKey: 'veldra_bb_digits_pos_v1',
        defaultPos: () => ({
            x:
                typeof window !== 'undefined'
                    ? Math.max(10, window.innerWidth >= 1280 ? window.innerWidth - 760 : window.innerWidth - 390)
                    : 640,
            y: 112,
        }),
        defaultSize: () => ({
            width: typeof window !== 'undefined' ? Math.min(375, window.innerWidth - 20) : 375,
            height: typeof window !== 'undefined' ? Math.min(720, window.innerHeight - 135) : 680,
        }),
        minWidth: 270,
        minHeight: 220,
    });

    React.useEffect(() => {
        try {
            localStorage.setItem(STATS_WINDOW_KEY, String(statsWindow));
        } catch {
            // ignore
        }
    }, [statsWindow]);

    React.useEffect(() => {
        try {
            localStorage.setItem(DISPLAY_COUNT_KEY, String(displayCount));
        } catch {
            // ignore
        }
    }, [displayCount]);

    React.useEffect(() => {
        try {
            localStorage.setItem(GUIDANCE_ON_KEY, guidanceEnabled ? '1' : '0');
        } catch {
            // ignore
        }
    }, [guidanceEnabled]);

    // Toggle panel from Bot Builder toolbar
    React.useEffect(() => {
        const onToggle = () => {
            setIsOpen(prev => {
                const next = !prev;
                if (next) drag.setIsMinimized(false);
                return next;
            });
        };
        globalObserver.register(BOT_BUILDER_DIGITS_TOGGLE_EVENT, onToggle);
        return () => globalObserver.unregister(BOT_BUILDER_DIGITS_TOGGLE_EVENT, onToggle);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Live Smart Entry threshold updates from Smart Entry drawer
    React.useEffect(() => {
        const onEntryCfgChanged = (next: TSmartEntryConfig) => {
            if (next && typeof next === 'object') setEntryCfg(next);
        };
        globalObserver.register(BOT_BUILDER_ENTRY_CONFIG_EVENT, onEntryCfgChanged);
        return () => globalObserver.unregister(BOT_BUILDER_ENTRY_CONFIG_EVENT, onEntryCfgChanged);
    }, []);

    // Sync active trade parameters from Bot Builder workspace
    React.useEffect(() => {
        if (!isOpen || dashboard.active_tab !== DBOT_TABS.BOT_BUILDER) return;
        const syncFromWorkspace = () => {
            try {
                const ws = window.Blockly?.derivWorkspace;
                if (!ws) return;
                const blocks = ws.getAllBlocks?.(false) || [];
                const mktBlock = blocks.find(b => b.type === 'trade_definition_market');
                const ttBlock = blocks.find(b => b.type === 'trade_definition_tradetype');
                const ctBlock = blocks.find(b => b.type === 'trade_definition_contracttype');
                const optBlock = blocks.find(b => b.type === 'trade_definition_tradeoptions');

                const sym = mktBlock?.getFieldValue?.('SYMBOL_LIST') || 'R_100';
                const tradeType = ttBlock?.getFieldValue?.('TRADETYPE_LIST') || '';
                let contractType = ctBlock?.getFieldValue?.('TYPE_LIST') || '';
                if (!contractType || contractType.toLowerCase() === 'both') {
                    const purBlock = blocks.find(b => b.type === 'purchase');
                    const purType = purBlock?.getFieldValue?.('PURCHASE_LIST');
                    if (purType) contractType = purType;
                }

                let prediction = '';
                const predInput = optBlock?.getInput?.('PREDICTION');
                const predTarget = predInput?.connection?.targetBlock?.();
                if (predTarget && ['math_number', 'math_number_positive'].includes(predTarget.type)) {
                    prediction = String(predTarget.getFieldValue?.('NUM') ?? '');
                }

                const ctx: TTradeContext = {
                    symbol: sym,
                    tradeType,
                    contractType,
                    prediction,
                };
                setWsTrade(prev =>
                    prev.symbol === ctx.symbol &&
                    prev.tradeType === ctx.tradeType &&
                    prev.contractType === ctx.contractType &&
                    prev.prediction === ctx.prediction
                        ? prev
                        : ctx
                );

                if (prediction && prediction !== prevWsPredRef.current) {
                    prevWsPredRef.current = prediction;
                    setLocalBarrier(null);
                }
            } catch {
                // ignore
            }
        };
        syncFromWorkspace();
        const id = setInterval(syncFromWorkspace, 1200);
        return () => clearInterval(id);
    }, [isOpen, dashboard.active_tab]);

    const activeSymbol = marketOverride === 'auto' ? wsTrade.symbol || 'R_100' : marketOverride;
    const requestCount = Math.max(120, statsWindow, displayCount);
    const shouldStream = isOpen && dashboard.active_tab === DBOT_TABS.BOT_BUILDER;
    const stream = useLiveTickStream(shouldStream ? activeSymbol : '', requestCount);

    const parsedWsPred =
        wsTrade.prediction !== undefined && wsTrade.prediction !== ''
            ? Math.max(0, Math.min(9, Math.floor(Number(wsTrade.prediction))))
            : null;
    const barrier =
        localBarrier !== null
            ? localBarrier
            : parsedWsPred !== null && Number.isFinite(parsedWsPred)
              ? parsedWsPred
              : 5;

    const displayMode = resolveDisplayMode(wsTrade.tradeType, wsTrade.contractType);
    const strategyBadge = getStrategyBadge(displayMode);

    // Slice stats window (for circular percentage rings) & display window (for tile grid)
    const statsDigits = stream.digits.slice(-statsWindow);
    const shownDigits = stream.digits.slice(-displayCount);
    const shownPrices = stream.prices.slice(-displayCount);
    const currentDigit = stream.digits.length > 0 ? stream.digits[stream.digits.length - 1] : null;
    const prevPrice = stream.prices.length >= 2 ? stream.prices[stream.prices.length - 2] : null;
    const lastPrice = stream.prices.length >= 1 ? stream.prices[stream.prices.length - 1] : null;
    const lastMove: 'rise' | 'fall' | 'flat' =
        prevPrice === null || lastPrice === null
            ? 'flat'
            : lastPrice > prevPrice
              ? 'rise'
              : lastPrice < prevPrice
                ? 'fall'
                : 'flat';

    // Ring stats
    const { counts, pcts, highestDigit, lowestDigit } = React.useMemo(() => {
        const arr = Array(10).fill(0);
        statsDigits.forEach(d => {
            if (d >= 0 && d <= 9) arr[d] += 1;
        });
        const denom = statsDigits.length || 1;
        const p = arr.map(c => (c / denom) * 100);
        const sorted = arr
            .map((c, d) => ({ d, c }))
            .sort((a, b) => (b.c !== a.c ? b.c - a.c : a.d - b.d));
        return {
            counts: arr,
            pcts: p,
            highestDigit: statsDigits.length > 0 ? sorted[0].d : -1,
            lowestDigit: statsDigits.length > 0 ? sorted[sorted.length - 1].d : -1,
        };
    }, [statsDigits]);

    // Color tone helper for the tile grid (STRICTLY follows user's trade-type rules)
    const getTileTone = (digit: number, idxInShown: number): TColorTone => {
        if (displayMode === 'evenodd') {
            return digit % 2 === 0 ? 'blue' : 'red';
        }
        if (displayMode === 'overunder') {
            if (digit === barrier) return 'orange';
            return digit > barrier ? 'green' : 'red';
        }
        if (displayMode === 'risefall') {
            const pNow = shownPrices[idxInShown];
            const pPrev =
                idxInShown > 0
                    ? shownPrices[idxInShown - 1]
                    : stream.prices[stream.prices.length - shownPrices.length - 1];
            if (pNow !== undefined && pPrev !== undefined && pNow < pPrev) return 'red';
            return 'green';
        }
        if (displayMode === 'matchesdiffers') {
            return digit === barrier ? 'orange' : 'grey';
        }
        return digit === barrier ? 'orange' : 'grey';
    };

    const getPatternLetter = (digit: number, idxInShown: number): { ch: string; tone: TColorTone } => {
        const tone = getTileTone(digit, idxInShown);
        if (displayMode === 'evenodd') return { ch: digit % 2 === 0 ? 'E' : 'O', tone };
        if (displayMode === 'overunder') {
            if (digit === barrier) return { ch: '=', tone: 'orange' };
            return { ch: digit > barrier ? 'O' : 'U', tone };
        }
        if (displayMode === 'risefall') return { ch: tone === 'red' ? 'F' : 'R', tone };
        if (displayMode === 'matchesdiffers') return { ch: digit === barrier ? 'M' : 'D', tone };
        return { ch: String(digit), tone };
    };

    // Strict strategy-scoped entry guidance
    const guidance = React.useMemo(() => {
        if (!guidanceEnabled) return null;
        return evaluateStrategyOnlyGuidance(
            displayMode,
            { ...wsTrade, symbol: activeSymbol, tickId: stream.tickSequence },
            stream.digits,
            stream.prices,
            barrier,
            entryCfg,
            trackerRef.current,
            pcts,
            counts
        );
    }, [
        guidanceEnabled,
        displayMode,
        wsTrade,
        activeSymbol,
        stream.digits,
        stream.prices,
        stream.lastUpdatedAt,
        stream.tickSequence,
        barrier,
        entryCfg,
        pcts,
        counts,
    ]);

    const applyStatsInput = (raw: string) => {
        setStatsInput(raw);
        const n = Math.floor(Number(raw));
        if (Number.isFinite(n) && n >= 15 && n <= 1000) setStatsWindow(n);
    };

    const applyDisplayInput = (raw: string) => {
        setDisplayInput(raw);
        const n = Math.floor(Number(raw));
        if (Number.isFinite(n) && n >= 5 && n <= 100) setDisplayCount(n);
    };

    const handleUseEntryTrigger = () => {
        const ct = (wsTrade.contractType || '').toUpperCase();
        if (displayMode === 'risefall') {
            globalObserver.emit(BOT_BUILDER_ENTRY_TOGGLE_EVENT);
            return;
        }
        const payload: Partial<TSmartEntryConfig> = { enabled: true };
        if (displayMode === 'evenodd') {
            payload.mode = 'even_odd_smart';
            payload.eoTarget = ct === 'DIGITEVEN' ? 'EVEN' : 'ODD';
        } else if (displayMode === 'overunder') {
            payload.mode = 'over_under_smart';
            payload.ouDirection = ct === 'DIGITOVER' ? 'OVER' : 'UNDER';
            payload.ouPrediction = barrier;
        } else if (displayMode === 'matchesdiffers') {
            payload.mode = entryCfg.mode === 'differ_wait_rank' ? 'differ_wait_rank' : 'differ_auto';
        }
        globalObserver.emit(BOT_BUILDER_ENTRY_USE_EVENT, payload);
    };

    if (dashboard.active_tab !== DBOT_TABS.BOT_BUILDER || !isOpen) return null;

    if (drag.isMinimized) {
        return (
            <aside
                ref={drag.panelRef as React.RefObject<HTMLElement>}
                style={drag.style}
                className={classNames('bb-dp-pill', {
                    'is-trade-now': Boolean(guidanceEnabled && guidance?.ready),
                    'is-dragging': drag.isDragging,
                })}
                {...drag.dragHandleProps}
                aria-label={localize('Digits Distribution')}
            >
                <span className='bb-drag-grip' aria-hidden='true'>⋮⋮</span>
                <span className='bb-dp-live-dot' />
                <strong className='bb-dp-pill__sym'>{activeSymbol}</strong>
                <span className='bb-dp-pill__quote'>{stream.lastQuote}</span>
                <span className='bb-dp-pill__digit'>{currentDigit !== null ? currentDigit : '–'}</span>
                {guidanceEnabled && guidance?.ready && (
                    <span className='bb-dp-pill__signal'>{localize('TRADE')}</span>
                )}
                <button
                    type='button'
                    className='bb-dp-min-btn'
                    onClick={() => drag.setIsMinimized(false)}
                    title={localize('Expand')}
                    aria-label={localize('Expand')}
                >
                    □
                </button>
                <button
                    type='button'
                    className='bb-dp-close-btn'
                    onClick={() => setIsOpen(false)}
                    title={localize('Close')}
                    aria-label={localize('Close')}
                >
                    ×
                </button>
            </aside>
        );
    }

    // SVG Ring constants
    const RADIUS = 25;
    const CIRC = 2 * Math.PI * RADIUS;
    const last5Start = Math.max(0, shownDigits.length - 5);

    return (
        <aside
            ref={drag.panelRef as React.RefObject<HTMLElement>}
            style={drag.style}
            className={classNames('bb-dp-panel', { 'is-dragging': drag.isDragging || drag.isResizing })}
            aria-label={localize('Digits Distribution')}
        >
            {RESIZE_DIRS.map(dir => (
                <div key={dir} {...drag.getResizeHandleProps(dir)} />
            ))}
            <div className='bb-dp-panel__scroll'>
            {/* Card 1: ACTIVE MARKET (drag handle!) */}
            <section className='bb-dp-card bb-dp-card--market'>
                <div className='bb-dp-market__top' {...drag.dragHandleProps}>
                    <div className='bb-dp-market__status'>
                        <span className='bb-drag-grip' aria-hidden='true'>⋮⋮</span>
                        <span className='bb-dp-live-dot' />
                        <strong>{localize('ACTIVE MARKET')}</strong>
                        <span className='bb-dp-ticks-badge'>{statsDigits.length || statsWindow} TICKS</span>
                    </div>
                    <div className='bb-dp-head-btns'>
                        <button
                            type='button'
                            className='bb-dp-min-btn'
                            onClick={() => drag.setIsMinimized(true)}
                            title={localize('Minimize')}
                            aria-label={localize('Minimize')}
                        >
                            −
                        </button>
                        <button
                            type='button'
                            className='bb-dp-close-btn'
                            onClick={() => setIsOpen(false)}
                            title={localize('Close')}
                            aria-label={localize('Close')}
                        >
                            ×
                        </button>
                    </div>
                </div>

                <div className='bb-dp-market__selector-row'>
                    <span className='bb-dp-market__symbol'>{activeSymbol}</span>
                    <select
                        className='bb-dp-market__select'
                        value={marketOverride}
                        onChange={e => setMarketOverride(e.target.value)}
                        aria-label={localize('Active market selector')}
                    >
                        <option value='auto'>{localize('Workspace Auto')}</option>
                        {DEFAULT_VOLATILITY_MARKETS.map(m => (
                            <option key={m.symbol} value={m.symbol}>
                                {m.symbol} · {m.display_name}
                            </option>
                        ))}
                    </select>
                </div>

                <div className='bb-dp-market__price-row'>
                    <strong className='bb-dp-market__price'>{stream.lastQuote}</strong>
                    <span className={classNames('bb-dp-market__dir', `is-${lastMove}`)}>
                        {lastMove === 'rise' ? '▲' : lastMove === 'fall' ? '▼' : '•'}
                    </span>
                    <span className='bb-dp-market__last-badge'>
                        {currentDigit !== null ? currentDigit : '–'}
                    </span>
                </div>
            </section>

            {/* Card 2: Digit percentages (Circular rings 0-9) */}
            <section className='bb-dp-card bb-dp-card--rings'>
                <div className='bb-dp-card__head'>
                    <h3>{localize('Digit percentages')}</h3>
                    <label className='bb-dp-num-field'>
                        <span>{localize('Ticks')}</span>
                        <input
                            type='number'
                            min={15}
                            max={1000}
                            value={statsInput}
                            onChange={e => applyStatsInput(e.target.value)}
                            onBlur={() => setStatsInput(String(statsWindow))}
                        />
                    </label>
                </div>

                <div className='bb-dp-rings-grid'>
                    {counts.map((_, digit) => {
                        const pct = pcts[digit];
                        const isCurrent = digit === currentDigit;
                        const isHighest = digit === highestDigit;
                        const isLowest = digit === lowestDigit;
                        // Top arc scaled relative to ~20% max so differences look crisp & readable
                        const arcRatio = Math.max(0.08, Math.min(0.45, (pct / 100) * 2.2));
                        const dashLen = CIRC * arcRatio;

                        const ringColor = isCurrent
                            ? 'orange'
                            : isHighest
                              ? 'green'
                              : isLowest
                                ? 'red'
                                : 'slate';

                        return (
                            <button
                                key={digit}
                                type='button'
                                className={classNames('bb-dp-ring', `ring-${ringColor}`, {
                                    'is-current': isCurrent,
                                    'is-barrier':
                                        (displayMode === 'overunder' || displayMode === 'matchesdiffers') &&
                                        digit === barrier,
                                })}
                                onClick={() => {
                                    if (displayMode === 'overunder' || displayMode === 'matchesdiffers') {
                                        setLocalBarrier(digit);
                                    }
                                }}
                                title={`${localize('Digit')} ${digit}: ${pct.toFixed(1)}% (${counts[digit]}/${statsDigits.length})`}
                            >
                                <svg viewBox='0 0 64 64' className='bb-dp-ring__svg'>
                                    <circle
                                        cx='32'
                                        cy='32'
                                        r={RADIUS}
                                        className='bb-dp-ring__track'
                                    />
                                    <circle
                                        cx='32'
                                        cy='32'
                                        r={RADIUS}
                                        className='bb-dp-ring__arc'
                                        strokeDasharray={`${dashLen} ${CIRC}`}
                                        strokeDashoffset={CIRC * 0.25 + dashLen / 2}
                                    />
                                </svg>
                                <span className='bb-dp-ring__inner'>
                                    <b>{digit}</b>
                                    <small>{pct.toFixed(1)}%</small>
                                </span>
                                {isCurrent && <i className='bb-dp-ring__cursor' aria-hidden='true' />}
                            </button>
                        );
                    })}
                </div>
            </section>

            {/* Card 3: Last N digits + Guidance + Strategy + Tiles + Pattern + Entry guidance */}
            <section className='bb-dp-card bb-dp-card--tiles'>
                <div className='bb-dp-card__head'>
                    <div className='bb-dp-tiles-title'>
                        <h3>{localize('Last {{n}} digits', { n: displayCount })}</h3>
                        <span className='bb-dp-tiles-count'>
                            {shownDigits.length}/{displayCount}
                        </span>
                    </div>
                    <label className='bb-dp-num-field'>
                        <span>{localize('Display')}</span>
                        <input
                            type='number'
                            min={5}
                            max={100}
                            value={displayInput}
                            onChange={e => applyDisplayInput(e.target.value)}
                            onBlur={() => setDisplayInput(String(displayCount))}
                        />
                    </label>
                </div>

                {/* Quick presets: 15, 25, 40 */}
                <div className='bb-dp-presets'>
                    {DISPLAY_PRESETS.map(n => (
                        <button
                            key={n}
                            type='button'
                            className={classNames('bb-dp-preset-pill', {
                                'is-active': displayCount === n,
                            })}
                            onClick={() => {
                                setDisplayCount(n);
                                setDisplayInput(String(n));
                            }}
                        >
                            {n}
                        </button>
                    ))}
                </div>

                {/* Guidance Toggle & Strategy Pill */}
                <div className='bb-dp-badges-row'>
                    <button
                        type='button'
                        className={classNames('bb-dp-guidance-pill', { 'is-on': guidanceEnabled })}
                        onClick={() => setGuidanceEnabled(prev => !prev)}
                    >
                        {guidanceEnabled ? localize('Guidance: On') : localize('Guidance: Off')}
                    </button>
                    <button
                        type='button'
                        className='bb-dp-strategy-pill'
                        onClick={() => globalObserver.emit(BOT_BUILDER_ENTRY_TOGGLE_EVENT)}
                        title={localize('Open Smart Entry Trigger settings')}
                    >
                        {localize('Strategy')}: {strategyBadge}
                    </button>
                </div>

                {/* Rounded Square Last Digits Grid (8 cols) */}
                {stream.isLoading && shownDigits.length === 0 ? (
                    <div className='bb-dp-empty'>{localize('Streaming live ticks...')}</div>
                ) : (
                    <div className='bb-dp-tiles-grid'>
                        {shownDigits.map((digit, idx) => {
                            const tone = getTileTone(digit, idx);
                            const isLatest = idx === shownDigits.length - 1;
                            return (
                                <span
                                    key={`${idx}-${digit}`}
                                    className={classNames('bb-dp-tile', `tone-${tone}`, {
                                        'is-latest': isLatest,
                                    })}
                                >
                                    {digit}
                                </span>
                            );
                        })}
                    </div>
                )}

                {/* Legend + Pattern (5t) */}
                <div className='bb-dp-legend-row'>
                    <div className='bb-dp-legend'>
                        {displayMode === 'evenodd' && (
                            <>
                                <span><i className='dot-blue' /> {localize('Even')}</span>
                                <span><i className='dot-red' /> {localize('Odd')}</span>
                            </>
                        )}
                        {displayMode === 'overunder' && (
                            <>
                                <span><i className='dot-green' /> {localize('Over')}</span>
                                <span><i className='dot-red' /> {localize('Under')}</span>
                                <span><i className='dot-orange' /> #{barrier}</span>
                            </>
                        )}
                        {displayMode === 'risefall' && (
                            <>
                                <span><i className='dot-green' /> {localize('Rise')}</span>
                                <span><i className='dot-red' /> {localize('Fall')}</span>
                            </>
                        )}
                        {displayMode === 'matchesdiffers' && (
                            <>
                                <span><i className='dot-orange' /> {localize('Match')}</span>
                                <span><i className='dot-grey' /> {localize('Differ')}</span>
                            </>
                        )}
                    </div>

                    <div className='bb-dp-pattern'>
                        <span>{localize('Pattern (5t):')}</span>
                        <div className='bb-dp-pattern__items'>
                            {shownDigits.slice(last5Start).map((d, i) => {
                                const info = getPatternLetter(d, last5Start + i);
                                return (
                                    <b key={`${i}-${d}`} className={classNames('bb-dp-pat-chip', `tone-${info.tone}`)}>
                                        {info.ch}
                                    </b>
                                );
                            })}
                        </div>
                    </div>
                </div>

                {/* Strategy-Scoped Entry Guidance / Glowing TRADE NOW Card (Guidance ONLY) */}
                {guidanceEnabled && guidance && (
                    guidance.ready ? (
                        <div className='bb-dp-trade-now'>
                            <div className='bb-dp-trade-now__glow' />
                            <div className='bb-dp-trade-now__inner'>
                                <div className='bb-dp-trade-now__head'>
                                    <span className='bb-dp-trade-now__badge'>
                                        <i /> {localize('TRADE NOW')}
                                    </span>
                                    {guidance.entryDigit !== null && (
                                        <span className='bb-dp-trade-now__digit'>
                                            #{guidance.entryDigit}
                                        </span>
                                    )}
                                </div>
                                <div className='bb-dp-trade-now__pill'>{guidance.pillText}</div>
                                <p className='bb-dp-trade-now__detail'>{guidance.detailText}</p>
                                <div className='bb-dp-trade-now__foot'>
                                    <span>{localize('Guidance only')} · {guidance.statsLabel}</span>
                                </div>
                            </div>
                        </div>
                    ) : (
                        <div className='bb-dp-guidance-box'>
                            <strong>{localize('Entry guidance')}</strong>
                            <div className='bb-dp-guidance-box__pill'>{guidance.pillText}</div>
                        </div>
                    )
                )}

                {/* Dedicated Button to Use Entry Trigger for the strategy currently set */}
                <button
                    type='button'
                    className={classNames('bb-dp-use-trigger-btn', {
                        'is-active': entryCfg.enabled && entryCfg.mode !== 'off',
                    })}
                    onClick={handleUseEntryTrigger}
                >
                    <svg viewBox='0 0 24 24' width='15' height='15' fill='none' stroke='currentColor' strokeWidth='2.2' aria-hidden='true'>
                        <path d='M13 2L3 14h9l-1 8 10-12h-9l1-8z' />
                    </svg>
                    <span>
                        {displayMode === 'risefall'
                            ? localize('Open Entry Trigger Settings')
                            : entryCfg.enabled && entryCfg.mode !== 'off'
                              ? localize('Entry Trigger Active ({{s}}) — Configure', { s: strategyBadge })
                              : localize('Use Entry Trigger ({{s}})', { s: strategyBadge })}
                    </span>
                </button>
            </section>
            </div>
        </aside>
    );
});

export default BotBuilderDigitsPanel;
