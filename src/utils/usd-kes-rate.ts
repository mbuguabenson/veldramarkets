import React from 'react';

const RATE_CACHE_KEY = 'veldra_usd_kes_rate_v1';
const CUSTOM_RATE_KEY = 'veldra_usd_kes_custom_v1';
const DISPLAY_CURRENCY_KEY = 'veldra_display_currency_v1';
const RATE_EVENT = 'veldra:usd-kes-rate';
const DISPLAY_CURRENCY_EVENT = 'veldra:display-currency';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const DEFAULT_USD_KES_RATE = 129.0;

export type TDisplayCurrency = 'USD' | 'KES';

type TRateState = {
    rate: number;
    updatedAt: number | null;
    source: 'live' | 'cache' | 'custom' | 'fallback';
    isLoading: boolean;
};

const readStoredRate = (): { rate: number; updatedAt: number | null; source: TRateState['source'] } => {
    try {
        const customRaw = localStorage.getItem(CUSTOM_RATE_KEY);
        const customNum = customRaw ? parseFloat(customRaw) : NaN;
        if (Number.isFinite(customNum) && customNum > 0) {
            return { rate: customNum, updatedAt: Date.now(), source: 'custom' };
        }
        const raw = localStorage.getItem(RATE_CACHE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (typeof parsed?.rate === 'number' && parsed.rate > 0) {
                return {
                    rate: parsed.rate,
                    updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : null,
                    source: 'cache',
                };
            }
        }
    } catch {
        // ignore storage errors
    }
    return { rate: DEFAULT_USD_KES_RATE, updatedAt: null, source: 'fallback' };
};

export const readDisplayCurrency = (): TDisplayCurrency => {
    try {
        return localStorage.getItem(DISPLAY_CURRENCY_KEY) === 'KES' ? 'KES' : 'USD';
    } catch {
        return 'USD';
    }
};

export const setGlobalDisplayCurrency = (currency: TDisplayCurrency) => {
    try {
        localStorage.setItem(DISPLAY_CURRENCY_KEY, currency);
    } catch {
        // ignore
    }
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event(DISPLAY_CURRENCY_EVENT));
    }
};

export const getCachedUsdKesRate = (): number => readStoredRate().rate;

export const emitRateUpdate = () => {
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event(RATE_EVENT));
    }
};

export const setCustomUsdKesRate = (rate: number | null) => {
    try {
        if (rate && Number.isFinite(rate) && rate > 0) {
            localStorage.setItem(CUSTOM_RATE_KEY, String(rate));
        } else {
            localStorage.removeItem(CUSTOM_RATE_KEY);
        }
        emitRateUpdate();
    } catch {
        // ignore
    }
};

let inflightFetch: Promise<number | null> | null = null;

export const fetchLiveUsdKesRate = async (force = false): Promise<number | null> => {
    if (!force) {
        try {
            const customRaw = localStorage.getItem(CUSTOM_RATE_KEY);
            if (customRaw && parseFloat(customRaw) > 0) {
                return parseFloat(customRaw);
            }
            const raw = localStorage.getItem(RATE_CACHE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (
                    typeof parsed?.rate === 'number' &&
                    parsed.rate > 0 &&
                    typeof parsed.updatedAt === 'number' &&
                    Date.now() - parsed.updatedAt < CACHE_TTL_MS
                ) {
                    return parsed.rate;
                }
            }
        } catch {
            // ignore
        }
    }

    if (inflightFetch) return inflightFetch;

    inflightFetch = (async () => {
        try {
            const res = await fetch('https://open.er-api.com/v6/latest/USD', { cache: 'no-store' });
            if (!res.ok) return null;
            const json = await res.json();
            const kes = Number(json?.rates?.KES);
            if (!Number.isFinite(kes) || kes <= 0) return null;
            try {
                if (force) localStorage.removeItem(CUSTOM_RATE_KEY);
                localStorage.setItem(RATE_CACHE_KEY, JSON.stringify({ rate: kes, updatedAt: Date.now() }));
            } catch {
                // ignore
            }
            emitRateUpdate();
            return kes;
        } catch {
            return null;
        } finally {
            inflightFetch = null;
        }
    })();

    return inflightFetch;
};

export const useUsdKesRate = () => {
    const [state, setState] = React.useState<TRateState>(() => ({
        ...readStoredRate(),
        isLoading: false,
    }));

    const refresh = React.useCallback(async (force = true) => {
        setState(prev => ({ ...prev, isLoading: true }));
        const live = await fetchLiveUsdKesRate(force);
        const latest = readStoredRate();
        setState({
            rate: live && force ? live : latest.rate,
            updatedAt: latest.updatedAt,
            source: live && force ? 'live' : latest.source,
            isLoading: false,
        });
    }, []);

    const setCustomRate = React.useCallback((rate: number | null) => {
        setCustomUsdKesRate(rate);
        const latest = readStoredRate();
        setState({ ...latest, isLoading: false });
    }, []);

    React.useEffect(() => {
        const handleSync = () => {
            setState(prev => ({ ...prev, ...readStoredRate() }));
        };
        window.addEventListener(RATE_EVENT, handleSync);
        window.addEventListener('storage', handleSync);

        const initial = readStoredRate();
        const isStale = !initial.updatedAt || Date.now() - initial.updatedAt >= CACHE_TTL_MS;
        if (initial.source !== 'custom' && isStale) {
            fetchLiveUsdKesRate(false).then(live => {
                if (live) {
                    setState({ rate: live, updatedAt: Date.now(), source: 'live', isLoading: false });
                }
            });
        }

        return () => {
            window.removeEventListener(RATE_EVENT, handleSync);
            window.removeEventListener('storage', handleSync);
        };
    }, []);

    return {
        ...state,
        refresh,
        setCustomRate,
    };
};

export const useDisplayCurrency = () => {
    const [displayCurrency, setState] = React.useState<TDisplayCurrency>(readDisplayCurrency);
    const { rate, source, isLoading, refresh, setCustomRate } = useUsdKesRate();

    const setDisplayCurrency = React.useCallback((currency: TDisplayCurrency) => {
        setGlobalDisplayCurrency(currency);
        setState(currency);
    }, []);

    React.useEffect(() => {
        const sync = () => setState(readDisplayCurrency());
        window.addEventListener(DISPLAY_CURRENCY_EVENT, sync);
        window.addEventListener('storage', sync);
        return () => {
            window.removeEventListener(DISPLAY_CURRENCY_EVENT, sync);
            window.removeEventListener('storage', sync);
        };
    }, []);

    return {
        displayCurrency,
        setDisplayCurrency,
        rate,
        source,
        isLoading,
        refresh,
        setCustomRate,
    };
};

export const convertDisplayAmount = (
    amount: number | string,
    baseCurrency: string | undefined,
    displayCurrency: TDisplayCurrency,
    rate: number
): { value: number; currency: string } => {
    const num =
        typeof amount === 'string' ? parseFloat(amount.replace(/,/g, '')) : Number(amount);
    const safeNum = Number.isFinite(num) ? num : 0;
    const base = (baseCurrency || 'USD').toUpperCase();
    if (base === 'USD' && displayCurrency === 'KES') {
        return { value: safeNum * (rate > 0 ? rate : DEFAULT_USD_KES_RATE), currency: 'KES' };
    }
    return { value: safeNum, currency: base };
};

export const formatKes = (kesAmount: number): string =>
    `KES ${Number(kesAmount || 0).toLocaleString('en-KE', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })}`;

export const formatDisplayMoney = (
    amount: number | string,
    baseCurrency: string | undefined,
    displayCurrency: TDisplayCurrency,
    rate: number,
    signed = false
): string => {
    const converted = convertDisplayAmount(amount, baseCurrency, displayCurrency, rate);
    const prefix = signed && converted.value > 0 ? '+' : converted.value < 0 ? '-' : '';
    const formatted = Math.abs(converted.value).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
    return `${prefix}${formatted} ${converted.currency}`;
};
