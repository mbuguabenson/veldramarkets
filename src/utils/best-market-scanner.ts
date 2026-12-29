// @ts-nocheck — interacts with vendored Deriv WebSocket instance
import { api_base } from '@/external/bot-skeleton';
import { TMarketOption } from '@/pages/terminal/bot-config-xml';

export type TMarketScore = {
    market: TMarketOption;
    score: number; // higher = better aligned with trade type/contract
    edgePct: number; // percentage metric displayed to user
    edgeLabel: string;
    sampleSize: number;
    lastDigit: number;
    lastQuote: string;
    evenPct: number;
    oddPct: number;
    risePct: number;
    fallPct: number;
};

type TCachedHistory = {
    ts: number;
    prices: number[];
    pipSize: number;
};

const CACHE_TTL_MS = 15_000;
const historyCache = new Map<string, TCachedHistory>();

const getLastDigit = (price: number, pipSize: number): number => {
    const str = price.toFixed(Math.max(0, pipSize));
    const n = parseInt(str.charAt(str.length - 1), 10);
    return Number.isFinite(n) ? n : 0;
};

const fetchTicksHistory = async (symbol: string, count = 60): Promise<TCachedHistory | null> => {
    const cached = historyCache.get(symbol);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS && cached.prices.length >= 20) {
        return cached;
    }
    if (!api_base.api || api_base.api.connection?.readyState !== 1) {
        return cached || null;
    }
    try {
        const timeout = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('tick scan timeout')), 4500)
        );
        const res = await Promise.race([
            api_base.api.send({
                ticks_history: symbol,
                count,
                end: 'latest',
                style: 'ticks',
            }),
            timeout,
        ]);
        const prices: number[] = Array.isArray(res?.history?.prices)
            ? res.history.prices.map((p: unknown) => Number(p)).filter(Number.isFinite)
            : [];
        if (prices.length === 0) return null;
        const map = (api_base as { pip_sizes?: Record<string, number> })?.pip_sizes;
        const pipSize =
            typeof res?.pip_size === 'number'
                ? res.pip_size
                : typeof map?.[symbol] === 'number'
                  ? map[symbol]
                  : 2;
        const entry = { ts: Date.now(), prices, pipSize };
        historyCache.set(symbol, entry);
        return entry;
    } catch {
        return cached || null;
    }
};

const scoreMarket = (
    market: TMarketOption,
    data: TCachedHistory,
    contractType: string,
    prediction: string | number
): TMarketScore => {
    const { prices, pipSize } = data;
    const digits = prices.map(p => getLastDigit(p, pipSize));
    const n = digits.length || 1;
    const pred = Math.max(0, Math.min(9, Math.floor(Number(prediction) || 0)));

    const evenCount = digits.filter(d => d % 2 === 0).length;
    const oddCount = n - evenCount;
    const evenPct = (evenCount / n) * 100;
    const oddPct = (oddCount / n) * 100;

    let rises = 0;
    let falls = 0;
    for (let i = 1; i < prices.length; i++) {
        if (prices[i] > prices[i - 1]) rises += 1;
        else if (prices[i] < prices[i - 1]) falls += 1;
    }
    const rfTotal = rises + falls || 1;
    const risePct = (rises / rfTotal) * 100;
    const fallPct = (falls / rfTotal) * 100;

    const overPct = (digits.filter(d => d > pred).length / n) * 100;
    const underPct = (digits.filter(d => d < pred).length / n) * 100;
    const matchPct = (digits.filter(d => d === pred).length / n) * 100;
    const differPct = 100 - matchPct;

    // Slight recent-10 momentum factor to break ties cleanly
    const recent10 = digits.slice(-10);
    const rLen = recent10.length || 1;
    const rEvenPct = (recent10.filter(d => d % 2 === 0).length / rLen) * 100;
    const rOverPct = (recent10.filter(d => d > pred).length / rLen) * 100;
    const rUnderPct = (recent10.filter(d => d < pred).length / rLen) * 100;

    const ct = (contractType || '').toUpperCase();
    let score = 50;
    let edgePct = 50;
    let edgeLabel = 'Bias';

    if (ct === 'DIGITEVEN') {
        edgePct = evenPct;
        score = evenPct * 0.75 + rEvenPct * 0.25;
        edgeLabel = 'EVEN';
    } else if (ct === 'DIGITODD') {
        edgePct = oddPct;
        score = oddPct * 0.75 + (100 - rEvenPct) * 0.25;
        edgeLabel = 'ODD';
    } else if (ct === 'DIGITOVER') {
        edgePct = overPct;
        score = overPct * 0.75 + rOverPct * 0.25;
        edgeLabel = `OVER ${pred}`;
    } else if (ct === 'DIGITUNDER') {
        edgePct = underPct;
        score = underPct * 0.75 + rUnderPct * 0.25;
        edgeLabel = `UNDER ${pred}`;
    } else if (ct === 'DIGITMATCH') {
        edgePct = matchPct;
        score = matchPct;
        edgeLabel = `MATCH ${pred}`;
    } else if (ct === 'DIGITDIFF') {
        edgePct = differPct;
        score = differPct;
        edgeLabel = `DIFFER ${pred}`;
    } else if (ct === 'CALL' || ct === 'CALLE') {
        edgePct = risePct;
        score = risePct;
        edgeLabel = 'RISE';
    } else if (ct === 'PUT' || ct === 'PUTE') {
        edgePct = fallPct;
        score = fallPct;
        edgeLabel = 'FALL';
    } else {
        // 'both' or unknown — pick strongest directional/digit bias
        const bestBias = Math.max(evenPct, oddPct, risePct, fallPct);
        edgePct = bestBias;
        score = bestBias;
        edgeLabel =
            bestBias === evenPct
                ? 'EVEN'
                : bestBias === oddPct
                  ? 'ODD'
                  : bestBias === risePct
                    ? 'RISE'
                    : 'FALL';
    }

    const lastPrice = prices[prices.length - 1] ?? 0;
    return {
        market,
        score,
        edgePct,
        edgeLabel,
        sampleSize: n,
        lastDigit: digits[digits.length - 1] ?? 0,
        lastQuote: lastPrice.toFixed(pipSize),
        evenPct,
        oddPct,
        risePct,
        fallPct,
    };
};

export const scanBestMarkets = async (
    markets: TMarketOption[],
    contractType: string,
    prediction: string | number = 4,
    sampleCount = 60
): Promise<TMarketScore[]> => {
    const pool = (markets || []).slice(0, 12);
    if (pool.length === 0) return [];

    const results: TMarketScore[] = [];
    const batchSize = 3;
    for (let i = 0; i < pool.length; i += batchSize) {
        const chunk = pool.slice(i, i + batchSize);
        const settled = await Promise.all(
            chunk.map(async m => {
                const hist = await fetchTicksHistory(m.symbol, sampleCount);
                if (!hist) return null;
                return scoreMarket(m, hist, contractType, prediction);
            })
        );
        settled.forEach(item => {
            if (item) results.push(item);
        });
    }

    return results.sort((a, b) => b.score - a.score);
};
