export type TDigitRank = 'most' | 'second' | 'third' | 'least' | 'second_least';

export type TSmartEntryMode =
    | 'off'
    | 'bar_rank'
    | 'differ_auto'
    | 'differ_wait_rank'
    | 'over_under_smart'
    | 'even_odd_smart';

export type TSmartEntryConfig = {
    enabled: boolean;
    mode: TSmartEntryMode;
    sampleWindow: number;
    // Bar rank trigger
    targetRank: TDigitRank;
    pctOperator: 'gte' | 'lte';
    pctThreshold: number;
    // Auto-Differ Entry 1
    differMaxPct: number;
    differMissTicks: number;
    differRequireFalling: boolean;
    // Over / Under Smart
    ouDirection: 'OVER' | 'UNDER';
    ouPrediction: number;
    ouMaxExcludedLast7: number;
    ouMaxExcludedLast15: number;
    // Even / Odd Smart
    eoTarget: 'EVEN' | 'ODD';
    eoMinTargetLast15: number;
    eoOppConsecutive: 2 | 3;
    eoAllowAlternating: boolean;
    eoMaxBurstRuns: number;
    eoPauseOnOppAppear: boolean;
};

export const DEFAULT_SMART_ENTRY: TSmartEntryConfig = {
    enabled: false,
    mode: 'off',
    sampleWindow: 100,
    targetRank: 'most',
    pctOperator: 'gte',
    pctThreshold: 12,
    differMaxPct: 10,
    differMissTicks: 2,
    differRequireFalling: true,
    ouDirection: 'UNDER',
    ouPrediction: 6,
    ouMaxExcludedLast7: 2,
    ouMaxExcludedLast15: 4,
    eoTarget: 'ODD',
    eoMinTargetLast15: 10,
    eoOppConsecutive: 2,
    eoAllowAlternating: true,
    eoMaxBurstRuns: 5,
    eoPauseOnOppAppear: false,
};

export type TSmartEntryTracker = {
    candidateDigit: number | null;
    missCount: number;
    lastTickSignature: string;
};

export const createEntryTracker = (): TSmartEntryTracker => ({
    candidateDigit: null,
    missCount: 0,
    lastTickSignature: '',
});

export type TSmartEntryEvaluation = {
    ready: boolean;
    reason: string;
    entryDigit: number | null;
    tradePrediction: number | null;
    contractType: string | null;
    burstLimit: number | null;
    statsLabel: string;
    rankDigitMap: Record<TDigitRank, number>;
    digitPcts: number[];
};

export const rankDigits = (digits: number[]) => {
    const counts = Array(10).fill(0);
    digits.forEach(d => {
        if (d >= 0 && d <= 9) counts[d] += 1;
    });
    const total = digits.length || 1;
    const pcts = counts.map(c => (c / total) * 100);
    const sortedDesc = counts
        .map((cnt, digit) => ({ digit, cnt, pct: pcts[digit] }))
        .sort((a, b) => (b.cnt !== a.cnt ? b.cnt - a.cnt : a.digit - b.digit));

    const rankDigitMap: Record<TDigitRank, number> = {
        most: sortedDesc[0].digit,
        second: sortedDesc[1].digit,
        third: sortedDesc[2].digit,
        second_least: sortedDesc[8].digit,
        least: sortedDesc[9].digit,
    };

    return { counts, pcts, sortedDesc, rankDigitMap };
};

export const RANK_LABELS: Record<TDigitRank, string> = {
    most: 'Most Appearing (Green)',
    second: '2nd Highest (Blue)',
    third: '3rd Most Appearing (Yellow)',
    second_least: '2nd Least Appearing',
    least: 'Least Appearing (Red)',
};

export type TTradeContext = {
    symbol?: string;
    tradeType?: string;
    contractType?: string;
    prediction?: string | number;
    burstRuns?: number;
    tickId?: number | string;
};

export const syncSmartEntryWithTrade = (
    entry: TSmartEntryConfig,
    ctx: TTradeContext
): TSmartEntryConfig => {
    const ct = (ctx.contractType || '').toUpperCase();
    const next: TSmartEntryConfig = { ...entry };
    let changed = false;

    if (ct === 'DIGITOVER' && next.ouDirection !== 'OVER') {
        next.ouDirection = 'OVER';
        changed = true;
    } else if (ct === 'DIGITUNDER' && next.ouDirection !== 'UNDER') {
        next.ouDirection = 'UNDER';
        changed = true;
    } else if (ct === 'DIGITEVEN' && next.eoTarget !== 'EVEN') {
        next.eoTarget = 'EVEN';
        changed = true;
    } else if (ct === 'DIGITODD' && next.eoTarget !== 'ODD') {
        next.eoTarget = 'ODD';
        changed = true;
    }

    if (ctx.prediction !== undefined && ctx.prediction !== '') {
        const p = Math.max(0, Math.min(9, Math.floor(Number(ctx.prediction))));
        if (Number.isFinite(p) && next.ouPrediction !== p) {
            next.ouPrediction = p;
            changed = true;
        }
    }

    return changed ? next : entry;
};

export const evaluateSmartEntry = (
    allDigits: number[],
    config: TSmartEntryConfig,
    tracker?: TSmartEntryTracker,
    tradeContext?: TTradeContext
): TSmartEntryEvaluation => {
    const effectiveConfig = tradeContext ? syncSmartEntryWithTrade(config, tradeContext) : config;
    const sampleSize = Math.max(15, Math.min(1000, Math.floor(effectiveConfig.sampleWindow || 100)));
    const digits = allDigits.slice(-sampleSize);
    const { counts, pcts, rankDigitMap } = rankDigits(digits);
    const lastDigit = digits.length > 0 ? digits[digits.length - 1] : null;
    const tickSig =
        tradeContext?.tickId !== undefined
            ? `${tradeContext.symbol || ''}:${tradeContext.tickId}`
            : `${allDigits.length}:${lastDigit}`;
    const isNewTick = tracker ? tracker.lastTickSignature !== tickSig : true;
    if (tracker) tracker.lastTickSignature = tickSig;

    const baseResult: TSmartEntryEvaluation = {
        ready: false,
        reason: 'Entry trigger disabled',
        entryDigit: null,
        tradePrediction: null,
        contractType: null,
        burstLimit: null,
        statsLabel: `${digits.length} ticks`,
        rankDigitMap,
        digitPcts: pcts,
    };

    if (!effectiveConfig.enabled || effectiveConfig.mode === 'off') {
        return { ...baseResult, ready: true, reason: 'No filter — immediate entry' };
    }

    if (digits.length < 15) {
        return {
            ...baseResult,
            reason: `Collecting ticks (${digits.length}/15)...`,
        };
    }

    // Use effectiveConfig (synced from user's active Bot Builder / Terminal / Strategy Builder parameters)
    config = effectiveConfig;

    // 1. BAR RANK + PERCENTAGE OVER LAST N DIGITS
    if (config.mode === 'bar_rank') {
        const targetDigit = rankDigitMap[config.targetRank];
        const targetPct = pcts[targetDigit];
        const opOk =
            config.pctOperator === 'lte'
                ? targetPct <= config.pctThreshold
                : targetPct >= config.pctThreshold;
        const opSym = config.pctOperator === 'lte' ? '≤' : '≥';
        const appeared = lastDigit === targetDigit;
        const ready = opOk && appeared;
        // For bar_rank, do NOT overwrite user's chosen trade prediction — only expose ranked digit info
        return {
            ...baseResult,
            ready,
            entryDigit: targetDigit,
            tradePrediction: null,
            statsLabel: `#${targetDigit} = ${targetPct.toFixed(1)}% (${counts[targetDigit]}x)`,
            reason: ready
                ? `Signal! #${targetDigit} (${RANK_LABELS[config.targetRank]}) ${targetPct.toFixed(1)}% ${opSym} ${config.pctThreshold}% appeared`
                : !opOk
                  ? `Waiting: #${targetDigit} is ${targetPct.toFixed(1)}% (need ${opSym} ${config.pctThreshold}%)`
                  : `Armed: waiting for #${targetDigit} (${targetPct.toFixed(1)}%) to appear`,
        };
    }

    // 2. AUTO-DIFFER ENTRY 1 (2nd least < maxPct, power decreasing, absent next N ticks)
    if (config.mode === 'differ_auto') {
        const candidate = rankDigitMap.second_least;
        const pct = pcts[candidate];
        const half = Math.max(5, Math.floor(digits.length / 2));
        const earlySlice = digits.slice(0, half);
        const recentSlice = digits.slice(half);
        const earlyPct = (earlySlice.filter(d => d === candidate).length / (earlySlice.length || 1)) * 100;
        const recentPct = (recentSlice.filter(d => d === candidate).length / (recentSlice.length || 1)) * 100;
        const powerFalling = recentPct <= earlyPct;
        const underPct = pct < (config.differMaxPct || 10);
        const requiredMiss = Math.max(1, Math.min(10, Math.floor(config.differMissTicks || 2)));

        let missCount = 0;
        if (tracker) {
            if (tracker.candidateDigit !== candidate) {
                tracker.candidateDigit = candidate;
                tracker.missCount = lastDigit === candidate ? 0 : 1;
            } else if (isNewTick) {
                tracker.missCount = lastDigit === candidate ? 0 : tracker.missCount + 1;
            }
            missCount = tracker.missCount;
        } else {
            // Stateless fallback: inspect trailing ticks
            for (let i = digits.length - 1; i >= 0 && digits[i] !== candidate; i--) {
                missCount += 1;
            }
        }

        const fallOk = !config.differRequireFalling || powerFalling;
        const missOk = missCount >= requiredMiss;
        const ready = underPct && fallOk && missOk;

        return {
            ...baseResult,
            ready,
            entryDigit: candidate,
            tradePrediction: candidate,
            contractType: 'DIGITDIFF',
            statsLabel: `2nd least #${candidate}: ${pct.toFixed(1)}% · ${recentPct.toFixed(1)}% vs ${earlyPct.toFixed(1)}% · miss ${missCount}/${requiredMiss}`,
            reason: ready
                ? `AUTO-DIFFER #${candidate} (${pct.toFixed(1)}% < ${config.differMaxPct}%, absent ${missCount} ticks)`
                : !underPct
                  ? `Waiting: 2nd least #${candidate} is ${pct.toFixed(1)}% (need < ${config.differMaxPct}%)`
                  : !fallOk
                    ? `Waiting: #${candidate} power rising (${recentPct.toFixed(1)}% > ${earlyPct.toFixed(1)}%)`
                    : `Watching #${candidate}: absent ${missCount}/${requiredMiss} ticks`,
        };
    }

    // 3. DIFFERS ENTRY 2 (wait for chosen rank digit to appear -> auto differ)
    if (config.mode === 'differ_wait_rank') {
        const targetDigit = rankDigitMap[config.targetRank];
        const targetPct = pcts[targetDigit];
        const ready = lastDigit === targetDigit;
        return {
            ...baseResult,
            ready,
            entryDigit: targetDigit,
            tradePrediction: targetDigit,
            contractType: 'DIGITDIFF',
            statsLabel: `${RANK_LABELS[config.targetRank]}: #${targetDigit} (${targetPct.toFixed(1)}%)`,
            reason: ready
                ? `AUTO-DIFFER #${targetDigit} appeared!`
                : `Waiting for ${RANK_LABELS[config.targetRank]} digit #${targetDigit} to appear`,
        };
    }

    // 4. OVER / UNDER SMART ENTRY (works dynamically for ALL predictions 0-9)
    if (config.mode === 'over_under_smart') {
        const pred = Math.max(0, Math.min(9, Math.floor(config.ouPrediction)));
        const isUnder = config.ouDirection === 'UNDER';
        const eligible: number[] = [];
        for (let d = 0; d <= 9; d++) {
            if (isUnder ? d < pred : d > pred) eligible.push(d);
        }
        if (eligible.length === 0) {
            return { ...baseResult, reason: `No eligible digits for ${config.ouDirection} ${pred}` };
        }
        // Highest appearing digit in eligible range (0..pred-1 for UNDER, pred+1..9 for OVER)
        let entryDigit = eligible[0];
        let bestCount = -1;
        eligible.forEach(d => {
            if (counts[d] > bestCount) {
                bestCount = counts[d];
                entryDigit = d;
            }
        });

        const isExcluded = (d: number) => (isUnder ? d >= pred : d <= pred);
        const last7 = digits.slice(-7);
        const last15 = digits.slice(-15);
        const ex7 = last7.filter(isExcluded).length;
        const ex15 = last15.filter(isExcluded).length;

        const ex7Ok = ex7 <= config.ouMaxExcludedLast7;
        const ex15Ok = ex15 <= config.ouMaxExcludedLast15;
        const appeared = lastDigit === entryDigit;
        const ready = ex7Ok && ex15Ok && appeared;

        const rangeLabel = isUnder ? `0–${pred - 1}` : `${pred + 1}–9`;
        return {
            ...baseResult,
            ready,
            entryDigit,
            tradePrediction: pred,
            contractType: isUnder ? 'DIGITUNDER' : 'DIGITOVER',
            statsLabel: `Entry #${entryDigit} (${rangeLabel}) · Excl 7t:${ex7}/${config.ouMaxExcludedLast7} · 15t:${ex15}/${config.ouMaxExcludedLast15}`,
            reason: ready
                ? `${config.ouDirection} ${pred} READY! Entry #${entryDigit} appeared (excl 7t:${ex7}, 15t:${ex15})`
                : !ex7Ok
                  ? `Paused: too many excluded digits in last 7 (${ex7} > ${config.ouMaxExcludedLast7})`
                  : !ex15Ok
                    ? `Paused: too many excluded digits in last 15 (${ex15} > ${config.ouMaxExcludedLast15})`
                    : `Armed: waiting for top ${rangeLabel} digit #${entryDigit} (live: ${lastDigit ?? '-'})`,
        };
    }

    // 5. EVEN / ODD SMART ENTRY
    if (config.mode === 'even_odd_smart') {
        const targetEven = config.eoTarget === 'EVEN';
        const isTarget = (d: number) => (targetEven ? d % 2 === 0 : d % 2 !== 0);
        const isOpp = (d: number) => !isTarget(d);
        const last15 = digits.slice(-15);
        const targetCount15 = last15.filter(isTarget).length;
        const oppCount15 = 15 - targetCount15;
        const biasOk = targetCount15 >= config.eoMinTargetLast15;

        // Pattern A: 2 or 3 consecutive opposite digits, immediately followed by 1 target digit
        const oppNeeded = config.eoOppConsecutive === 3 ? 3 : 2;
        const endsWithTarget = last15.length > oppNeeded && isTarget(last15[last15.length - 1]);
        let prevOppStreak = 0;
        for (let i = last15.length - 2; i >= 0 && isOpp(last15[i]); i--) {
            prevOppStreak += 1;
        }
        const patternConsecutive = endsWithTarget && prevOppStreak >= oppNeeded;

        // Pattern B: Alternating E/O E/O (4 digits ending on 2nd target digit)
        const l4 = last15.slice(-4);
        const patternAlt =
            config.eoAllowAlternating &&
            l4.length === 4 &&
            isOpp(l4[0]) &&
            isTarget(l4[1]) &&
            isOpp(l4[2]) &&
            isTarget(l4[3]);

        const ready = biasOk && (patternConsecutive || patternAlt);
        const oppLabel = targetEven ? 'ODD' : 'EVEN';
        return {
            ...baseResult,
            ready,
            entryDigit: lastDigit,
            contractType: targetEven ? 'DIGITEVEN' : 'DIGITODD',
            burstLimit: Math.max(1, Math.min(20, Math.floor(config.eoMaxBurstRuns || 5))),
            statsLabel: `Last15: ${targetCount15} ${config.eoTarget} / ${oppCount15} ${oppLabel} · opp streak ${prevOppStreak}`,
            reason: ready
                ? patternAlt
                    ? `${config.eoTarget} READY! Alternating E/O pattern detected (max ${config.eoMaxBurstRuns} runs)`
                    : `${config.eoTarget} READY! ${prevOppStreak}× ${oppLabel} → ${config.eoTarget} reversal (max ${config.eoMaxBurstRuns} runs)`
                : !biasOk
                  ? `Waiting: need ≥ ${config.eoMinTargetLast15} ${config.eoTarget} in last 15 (now ${targetCount15})`
                  : `Armed (${targetCount15}/15 ${config.eoTarget}): wait for ${oppNeeded}× ${oppLabel}→${config.eoTarget}${config.eoAllowAlternating ? ' or E/O/E/O' : ''}`,
        };
    }

    return baseResult;
};

/**
 * Checks whether an active Even/Odd burst should immediately pause because
 * excluded opposite digits started appearing.
 */
export const shouldPauseEvenOddBurst = (digits: number[], eoTarget: 'EVEN' | 'ODD'): boolean => {
    if (digits.length < 5) return false;
    const isOpp = (d: number) => (eoTarget === 'EVEN' ? d % 2 !== 0 : d % 2 === 0);
    // Require clear regime flip (4+ of last 5 opposite) instead of pausing on 2 normal martingale losses
    const last5Opp = digits.slice(-5).filter(isOpp).length;
    return last5Opp >= 4;
};

export const SMART_ENTRY_STORAGE_KEYS = {
    TERMINAL: 'veldra_smart_entry_terminal_v1',
    BOT_BUILDER: 'veldra_smart_entry_builder_v1',
};

export const loadSmartEntryConfig = (key: string): TSmartEntryConfig => {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return { ...DEFAULT_SMART_ENTRY };
        const parsed = JSON.parse(raw);
        return { ...DEFAULT_SMART_ENTRY, ...(parsed || {}) };
    } catch {
        return { ...DEFAULT_SMART_ENTRY };
    }
};

export const saveSmartEntryConfig = (key: string, config: TSmartEntryConfig) => {
    try {
        localStorage.setItem(key, JSON.stringify(config));
    } catch {
        // ignore storage errors
    }
};
