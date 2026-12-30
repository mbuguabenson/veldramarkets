// @ts-nocheck — interacts with vendored Deriv WebSocket instance
import React from 'react';
import { api_base } from '@/external/bot-skeleton';
import { onApiMessage, onConnectionRestored } from '@/external/bot-skeleton/services/api/connection-bus';

export type TTickStreamSnapshot = {
    symbol: string;
    digits: number[];
    prices: number[];
    lastQuote: string;
    lastDigit: number | null;
    pipSize: number;
    rise: number;
    fall: number;
    tickSequence: number;
    isLoading: boolean;
    error: string;
    lastUpdatedAt: number;
};

type TSymbolChannel = {
    symbol: string;
    digits: number[];
    prices: number[];
    pipSize: number;
    lastQuote: string;
    lastDigit: number | null;
    rise: number;
    fall: number;
    tickSequence: number;
    isLoading: boolean;
    error: string;
    subId: string | null;
    ownsSub: boolean;
    lastTickAt: number;
    lastRequestAt: number;
    listeners: Set<(snap: TTickStreamSnapshot) => void>;
    releaseTimer: ReturnType<typeof setTimeout> | null;
};

const MAX_BUFFER = 1000;
const STALE_MS = 8500;
const REQUEST_COOLDOWN_MS = 3500;
const RELEASE_GRACE_MS = 12000;

const getLastDigit = (price: number, pipSize: number): number => {
    const str = price.toFixed(Math.max(0, pipSize));
    const n = parseInt(str.charAt(str.length - 1), 10);
    return Number.isFinite(n) ? n : 0;
};

class LiveTickStreamManager {
    private channels = new Map<string, TSymbolChannel>();
    private msgSub: { unsubscribe?: () => void } | null = null;
    private restoreSub: { unsubscribe?: () => void } | null = null;
    private watchdogTimer: ReturnType<typeof setInterval> | null = null;

    private ensureGlobalListeners() {
        if (!this.msgSub) {
            this.msgSub = onApiMessage(({ data }) => {
                if (!data || data.msg_type !== 'tick' || !data.tick) return;
                const sym = data.tick.symbol;
                const ch = this.channels.get(sym);
                if (!ch) return;
                const quote = Number(data.tick.quote);
                if (!Number.isFinite(quote)) return;
                if (typeof data.tick.pip_size === 'number') {
                    ch.pipSize = data.tick.pip_size;
                }
                if (data.tick.id && !ch.subId) {
                    ch.subId = data.tick.id;
                }
                const prev = ch.prices.length > 0 ? ch.prices[ch.prices.length - 1] : null;
                if (prev !== null && quote !== prev) {
                    if (quote > prev) ch.rise += 1;
                    else ch.fall += 1;
                }
                const digit = getLastDigit(quote, ch.pipSize);
                ch.prices = [...ch.prices.slice(-(MAX_BUFFER - 1)), quote];
                ch.digits = [...ch.digits.slice(-(MAX_BUFFER - 1)), digit];
                ch.tickSequence += 1;
                ch.lastQuote = quote.toFixed(ch.pipSize);
                ch.lastDigit = digit;
                ch.lastTickAt = Date.now();
                ch.isLoading = false;
                ch.error = '';
                this.notify(ch);
            });
        }

        if (!this.restoreSub) {
            this.restoreSub = onConnectionRestored(() => {
                this.channels.forEach(ch => {
                    if (ch.listeners.size === 0) return;
                    ch.subId = null;
                    ch.ownsSub = false;
                    ch.lastRequestAt = 0;
                    this.fetchAndSubscribe(ch, Math.max(100, ch.digits.length || 100));
                });
            });
        }

        if (!this.watchdogTimer) {
            this.watchdogTimer = setInterval(() => {
                const now = Date.now();
                if (!api_base.api || api_base.api.connection?.readyState !== 1) return;
                this.channels.forEach(ch => {
                    if (ch.listeners.size === 0) return;
                    const silentFor = now - ch.lastTickAt;
                    const sinceReq = now - ch.lastRequestAt;
                    if (silentFor > STALE_MS && sinceReq > REQUEST_COOLDOWN_MS) {
                        this.reSubscribe(ch);
                    }
                });
            }, 4000);
        }
    }

    private getChannel(symbol: string): TSymbolChannel {
        let ch = this.channels.get(symbol);
        if (!ch) {
            const map = (api_base as { pip_sizes?: Record<string, number> })?.pip_sizes;
            ch = {
                symbol,
                digits: [],
                prices: [],
                pipSize: typeof map?.[symbol] === 'number' ? map[symbol] : 2,
                lastQuote: '--',
                lastDigit: null,
                rise: 0,
                fall: 0,
                tickSequence: 0,
                isLoading: true,
                error: '',
                subId: null,
                ownsSub: false,
                lastTickAt: 0,
                lastRequestAt: 0,
                listeners: new Set(),
                releaseTimer: null,
            };
            this.channels.set(symbol, ch);
        }
        return ch;
    }

    private snapshot(ch: TSymbolChannel): TTickStreamSnapshot {
        return {
            symbol: ch.symbol,
            digits: ch.digits,
            prices: ch.prices,
            lastQuote: ch.lastQuote,
            lastDigit: ch.lastDigit,
            pipSize: ch.pipSize,
            rise: ch.rise,
            fall: ch.fall,
            tickSequence: ch.tickSequence,
            isLoading: ch.isLoading,
            error: ch.error,
            lastUpdatedAt: ch.lastTickAt,
        };
    }

    private notify(ch: TSymbolChannel) {
        const snap = this.snapshot(ch);
        ch.listeners.forEach(fn => {
            try {
                fn(snap);
            } catch {
                // keep other subscribers healthy
            }
        });
    }

    private async reSubscribe(ch: TSymbolChannel) {
        if (!api_base.api || api_base.api.connection?.readyState !== 1) return;
        ch.lastRequestAt = Date.now();
        try {
            const res = await api_base.api.send({ ticks: ch.symbol, subscribe: 1 });
            if (res?.subscription?.id) {
                ch.subId = res.subscription.id;
                ch.ownsSub = true;
            }
            if (res?.tick?.quote !== undefined) {
                const quote = Number(res.tick.quote);
                if (Number.isFinite(quote)) {
                    if (typeof res.tick.pip_size === 'number') ch.pipSize = res.tick.pip_size;
                    ch.lastQuote = quote.toFixed(ch.pipSize);
                    ch.lastDigit = getLastDigit(quote, ch.pipSize);
                    ch.lastTickAt = Date.now();
                    ch.error = '';
                    this.notify(ch);
                }
            }
        } catch (err) {
            const code = err?.error?.code || '';
            if (code !== 'AlreadySubscribed') {
                // Try one-shot history refresh so UI stays fresh even if subscribe hits a limit
                await this.fetchHistoryOnly(ch, Math.max(100, ch.digits.length || 100));
            } else {
                // Mark as alive so we don't spam; global onApiMessage already receives ticks from existing sub
                ch.lastTickAt = Date.now();
            }
        }
    }

    private async fetchHistoryOnly(ch: TSymbolChannel, count: number) {
        if (!api_base.api || api_base.api.connection?.readyState !== 1) return;
        try {
            const hist = await api_base.api.send({
                ticks_history: ch.symbol,
                count: Math.min(MAX_BUFFER, Math.max(25, count)),
                end: 'latest',
                style: 'ticks',
            });
            this.applyHistoryResponse(ch, hist);
        } catch {
            // ignore transient error
        }
    }

    private applyHistoryResponse(ch: TSymbolChannel, res: any) {
        if (typeof res?.pip_size === 'number') ch.pipSize = res.pip_size;
        const prices: number[] = Array.isArray(res?.history?.prices)
            ? res.history.prices.map((p: unknown) => Number(p)).filter(Number.isFinite)
            : [];
        if (prices.length === 0) return;

        ch.prices = prices.slice(-MAX_BUFFER);
        ch.digits = ch.prices.map(p => getLastDigit(p, ch.pipSize));
        let r = 0;
        let f = 0;
        for (let i = 1; i < ch.prices.length; i++) {
            if (ch.prices[i] > ch.prices[i - 1]) r += 1;
            else if (ch.prices[i] < ch.prices[i - 1]) f += 1;
        }
        ch.rise = r;
        ch.fall = f;
        const last = ch.prices[ch.prices.length - 1];
        ch.lastQuote = last.toFixed(ch.pipSize);
        ch.lastDigit = ch.digits[ch.digits.length - 1];
        ch.lastTickAt = Date.now();
        ch.isLoading = false;
        ch.error = '';
        this.notify(ch);
    }

    async fetchAndSubscribe(ch: TSymbolChannel, desiredCount = 100) {
        if (!api_base.api || api_base.api.connection?.readyState !== 1) {
            ch.isLoading = false;
            ch.error = 'Waiting for Deriv connection...';
            this.notify(ch);
            return;
        }
        const now = Date.now();
        if (now - ch.lastRequestAt < 1200 && ch.digits.length >= desiredCount) return;
        ch.lastRequestAt = now;

        const requestCount = Math.min(MAX_BUFFER, Math.max(desiredCount, ch.digits.length || 100));
        if (ch.digits.length === 0) {
            ch.isLoading = true;
            this.notify(ch);
        }

        try {
            const res = await api_base.api.send({
                ticks_history: ch.symbol,
                count: requestCount,
                end: 'latest',
                style: 'ticks',
                subscribe: 1,
            });
            if (res?.subscription?.id) {
                ch.subId = res.subscription.id;
                ch.ownsSub = true;
            }
            this.applyHistoryResponse(ch, res);
        } catch (err) {
            const code = err?.error?.code || '';
            if (code === 'AlreadySubscribed') {
                // Keep existing subscription intact and hydrate history without subscribe flag
                ch.ownsSub = false;
                await this.fetchHistoryOnly(ch, requestCount);
            } else {
                ch.isLoading = false;
                ch.error = err?.error?.message || 'Waiting for live ticks...';
                this.notify(ch);
            }
        }
    }

    subscribe(
        symbol: string,
        desiredCount: number,
        listener: (snap: TTickStreamSnapshot) => void
    ): () => void {
        if (!symbol) return () => {};
        this.ensureGlobalListeners();

        const ch = this.getChannel(symbol);
        if (ch.releaseTimer) {
            clearTimeout(ch.releaseTimer);
            ch.releaseTimer = null;
        }
        ch.listeners.add(listener);

        // Immediately push cached snapshot so UI renders instantaneously
        listener(this.snapshot(ch));

        // Fetch/hydrate if we need more ticks or stream is stale
        const stale = Date.now() - ch.lastTickAt > STALE_MS;
        if (ch.digits.length < desiredCount || stale || !ch.subId) {
            this.fetchAndSubscribe(ch, desiredCount);
        }

        return () => {
            ch.listeners.delete(listener);
            if (ch.listeners.size === 0 && !ch.releaseTimer) {
                ch.releaseTimer = setTimeout(() => {
                    ch.releaseTimer = null;
                    if (ch.listeners.size > 0) return;
                    // Only forget a subscription we actually own (never disrupt DBot's own TicksService!)
                    if (ch.ownsSub && ch.subId && api_base.api?.connection?.readyState === 1 && !api_base.is_running) {
                        const id = ch.subId;
                        ch.subId = null;
                        ch.ownsSub = false;
                        Promise.resolve(api_base.api.send({ forget: id })).catch(() => {});
                    }
                }, RELEASE_GRACE_MS);
            }
        };
    }

    ensureHistory(symbol: string, desiredCount: number) {
        const ch = this.channels.get(symbol);
        if (!ch) return;
        if (ch.digits.length < desiredCount) {
            this.fetchHistoryOnly(ch, desiredCount);
        }
    }
}

export const liveTickStream = new LiveTickStreamManager();

export const useLiveTickStream = (symbol: string, sampleSize = 100): TTickStreamSnapshot => {
    const [snap, setSnap] = React.useState<TTickStreamSnapshot>({
        symbol,
        digits: [],
        prices: [],
        lastQuote: '--',
        lastDigit: null,
        pipSize: 2,
        rise: 0,
        fall: 0,
        tickSequence: 0,
        isLoading: true,
        error: '',
        lastUpdatedAt: 0,
    });

    React.useEffect(() => {
        if (!symbol) return;
        return liveTickStream.subscribe(symbol, sampleSize, next => {
            setSnap(next);
        });
    }, [symbol, sampleSize]);

    return snap;
};
