// @ts-nocheck — integrates with existing vendored Deriv API socket
import React from 'react';
import classNames from 'classnames';
import { api_base } from '@/external/bot-skeleton';
import DigitsDistributionBars from '@/components/digits-distribution-bars';
import { onApiMessage, onConnectionRestored } from '@/external/bot-skeleton/services/api/connection-bus';
import { localize } from '@deriv-com/translations';

type TDigitCirclesProps = {
    symbol: string;
    selectedPrediction?: string;
    tradeType?: string;
    contractType?: string;
    showBarsDefault?: boolean;
    onSelectDigit?: (digit: number) => void;
    onTickUpdate?: (info: { quote: string; lastDigit: number }) => void;
};

const SAMPLE_SIZES = [25, 50, 100, 250, 500, 1000];

const getLastDigit = (price: number, pipSize: number): number => {
    const str = price.toFixed(Math.max(0, pipSize));
    const ch = str.charAt(str.length - 1);
    const num = parseInt(ch, 10);
    return Number.isFinite(num) ? num : 0;
};

const DigitCirclesAnalysis = ({
    symbol,
    selectedPrediction,
    tradeType,
    contractType,
    showBarsDefault = true,
    onSelectDigit,
    onTickUpdate,
}: TDigitCirclesProps) => {
    const [sample_size, setSampleSize] = React.useState(100);
    const [barrier, setBarrier] = React.useState(() => {
        const p = Number(selectedPrediction);
        return selectedPrediction !== undefined && selectedPrediction !== '' && Number.isFinite(p)
            ? Math.max(0, Math.min(9, Math.floor(p)))
            : 4;
    });
    const [show_bars, setShowBars] = React.useState(showBarsDefault);
    const [digits, setDigits] = React.useState<number[]>([]);
    const [last_quote, setLastQuote] = React.useState<string>('--');
    const [rise_fall, setRiseFall] = React.useState<{ rise: number; fall: number }>({ rise: 0, fall: 0 });
    const [is_loading, setIsLoading] = React.useState(false);
    const [error_msg, setErrorMsg] = React.useState('');
    const pip_size_ref = React.useRef<number>(2);
    const prev_quote_ref = React.useRef<number | null>(null);
    const sub_id_ref = React.useRef<string | null>(null);
    const on_tick_ref = React.useRef(onTickUpdate);
    on_tick_ref.current = onTickUpdate;

    React.useEffect(() => {
        if (selectedPrediction === undefined || selectedPrediction === '') return;
        const p = Number(selectedPrediction);
        if (Number.isFinite(p)) {
            setBarrier(Math.max(0, Math.min(9, Math.floor(p))));
        }
    }, [selectedPrediction]);

    React.useEffect(() => {
        if (!symbol) return;
        let cancelled = false;

        const map = (api_base as { pip_sizes?: Record<string, number> })?.pip_sizes;
        pip_size_ref.current = typeof map?.[symbol] === 'number' ? map[symbol] : 2;

        setIsLoading(true);
        setErrorMsg('');

        const sub = onApiMessage(({ data }) => {
            if (cancelled || !data || data.msg_type !== 'tick' || !data.tick) return;
            if (data.tick.symbol !== symbol) return;
            const quote = Number(data.tick.quote);
            if (!Number.isFinite(quote)) return;
            if (typeof data.tick.pip_size === 'number') {
                pip_size_ref.current = data.tick.pip_size;
            }
            sub_id_ref.current = data.tick.id || sub_id_ref.current;
            const digit = getLastDigit(quote, pip_size_ref.current);
            const quoteStr = quote.toFixed(pip_size_ref.current);
            setLastQuote(quoteStr);
            on_tick_ref.current?.({ quote: quoteStr, lastDigit: digit });

            if (prev_quote_ref.current !== null && quote !== prev_quote_ref.current) {
                const up = quote > prev_quote_ref.current;
                setRiseFall(prev => ({
                    rise: prev.rise + (up ? 1 : 0),
                    fall: prev.fall + (!up ? 1 : 0),
                }));
            }
            prev_quote_ref.current = quote;

            setDigits(prev => [...prev.slice(-(sample_size - 1)), digit]);
        });

        const loadHistory = async () => {
            if (!api_base.api || api_base.api.connection?.readyState !== 1) {
                setErrorMsg(localize('Connect to Deriv to stream live digit ticks.'));
                setIsLoading(false);
                return;
            }
            try {
                const res = await api_base.api.send({
                    ticks_history: symbol,
                    count: sample_size,
                    end: 'latest',
                    style: 'ticks',
                    subscribe: 1,
                });
                if (cancelled) return;
                if (res?.subscription?.id) {
                    sub_id_ref.current = res.subscription.id;
                }
                const prices: number[] = Array.isArray(res?.history?.prices)
                    ? res.history.prices.map((p: unknown) => Number(p)).filter(Number.isFinite)
                    : [];
                if (typeof res?.pip_size === 'number') {
                    pip_size_ref.current = res.pip_size;
                }
                const list = prices.map(p => getLastDigit(p, pip_size_ref.current));
                setDigits(list);
                if (prices.length > 0) {
                    const last = prices[prices.length - 1];
                    prev_quote_ref.current = last;
                    const quoteStr = last.toFixed(pip_size_ref.current);
                    setLastQuote(quoteStr);
                    on_tick_ref.current?.({ quote: quoteStr, lastDigit: getLastDigit(last, pip_size_ref.current) });
                }
                let r = 0;
                let f = 0;
                for (let i = 1; i < prices.length; i++) {
                    if (prices[i] > prices[i - 1]) r++;
                    else if (prices[i] < prices[i - 1]) f++;
                }
                setRiseFall({ rise: r, fall: f });
            } catch (err) {
                if (!cancelled) {
                    const code = err?.error?.code || '';
                    if (code === 'AlreadySubscribed') {
                        // Stream is already active; try one-shot history without subscribe
                        try {
                            const hist = await api_base.api.send({
                                ticks_history: symbol,
                                count: sample_size,
                                end: 'latest',
                                style: 'ticks',
                            });
                            const prices: number[] = Array.isArray(hist?.history?.prices)
                                ? hist.history.prices.map((p: unknown) => Number(p)).filter(Number.isFinite)
                                : [];
                            if (!cancelled) {
                                setDigits(prices.map(p => getLastDigit(p, pip_size_ref.current)));
                                if (prices.length > 0) {
                                    prev_quote_ref.current = prices[prices.length - 1];
                                    setLastQuote(prices[prices.length - 1].toFixed(pip_size_ref.current));
                                }
                            }
                        } catch {
                            // keep quiet
                        }
                    } else {
                        setErrorMsg(err?.error?.message || localize('Waiting for live ticks...'));
                    }
                }
            } finally {
                if (!cancelled) setIsLoading(false);
            }
        };

        loadHistory();

        const restoreSub = onConnectionRestored(() => {
            if (!cancelled) {
                sub_id_ref.current = null;
                loadHistory();
            }
        });

        return () => {
            cancelled = true;
            sub?.unsubscribe?.();
            restoreSub?.unsubscribe?.();
            if (sub_id_ref.current && api_base.api?.connection?.readyState === 1) {
                const forgetId = sub_id_ref.current;
                sub_id_ref.current = null;
                Promise.resolve(api_base.api.send({ forget: forgetId })).catch(() => {});
            }
        };
    }, [symbol, sample_size]);

    const total = digits.length || 1;
    const counts = React.useMemo(() => {
        const arr = Array(10).fill(0);
        digits.forEach(d => {
            if (d >= 0 && d <= 9) arr[d] += 1;
        });
        return arr;
    }, [digits]);

    const maxCount = Math.max(...counts, 1);
    // Rank digits uniquely: 1st = green, 2nd = blue, 3rd = yellow, least = red, others = grey
    const sortedByFreq = React.useMemo(() => {
        return counts
            .map((cnt, digit) => ({ digit, cnt }))
            .sort((a, b) => (b.cnt !== a.cnt ? b.cnt - a.cnt : a.digit - b.digit));
    }, [counts]);

    const rankByDigit = React.useMemo(() => {
        const map: Record<number, 'first' | 'second' | 'third' | 'least' | 'other'> = {};
        if (digits.length === 0) return map;
        sortedByFreq.forEach((entry, idx) => {
            if (idx === 0) map[entry.digit] = 'first';
            else if (idx === 1) map[entry.digit] = 'second';
            else if (idx === 2) map[entry.digit] = 'third';
            else if (idx === sortedByFreq.length - 1) map[entry.digit] = 'least';
            else map[entry.digit] = 'other';
        });
        return map;
    }, [digits.length, sortedByFreq]);

    const currentDigit = digits.length > 0 ? digits[digits.length - 1] : null;
    const evenCount = digits.filter(d => d % 2 === 0).length;
    const oddCount = digits.length - evenCount;
    const overCount = digits.filter(d => d > barrier).length;
    const underCount = digits.filter(d => d < barrier).length;
    const matchCount = counts[barrier] || 0;
    const differCount = Math.max(0, digits.length - matchCount);
    const rfTotal = rise_fall.rise + rise_fall.fall || 1;

    // Active trade-type frequency summary
    const activeTradeFreq = React.useMemo(() => {
        const ct = (contractType || '').toUpperCase();
        const tt = (tradeType || '').toLowerCase();
        const n = digits.length || 1;

        if (ct === 'DIGITEVEN') {
            return { label: 'EVEN', count: evenCount, total: digits.length, pct: (evenCount / n) * 100, tone: 'pos' };
        }
        if (ct === 'DIGITODD') {
            return { label: 'ODD', count: oddCount, total: digits.length, pct: (oddCount / n) * 100, tone: 'neg' };
        }
        if (ct === 'DIGITOVER') {
            return { label: `OVER ${barrier}`, count: overCount, total: digits.length, pct: (overCount / n) * 100, tone: 'pos' };
        }
        if (ct === 'DIGITUNDER') {
            return { label: `UNDER ${barrier}`, count: underCount, total: digits.length, pct: (underCount / n) * 100, tone: 'neg' };
        }
        if (ct === 'DIGITMATCH') {
            return { label: `MATCH ${barrier}`, count: matchCount, total: digits.length, pct: (matchCount / n) * 100, tone: 'match' };
        }
        if (ct === 'DIGITDIFF') {
            return { label: `DIFFER ${barrier}`, count: differCount, total: digits.length, pct: (differCount / n) * 100, tone: 'pos' };
        }
        if (ct === 'CALL' || ct === 'CALLE') {
            const rfCnt = rise_fall.rise + rise_fall.fall;
            return { label: 'RISE', count: rise_fall.rise, total: rfCnt, pct: (rise_fall.rise / rfTotal) * 100, tone: 'pos' };
        }
        if (ct === 'PUT' || ct === 'PUTE') {
            const rfCnt = rise_fall.rise + rise_fall.fall;
            return { label: 'FALL', count: rise_fall.fall, total: rfCnt, pct: (rise_fall.fall / rfTotal) * 100, tone: 'neg' };
        }
        if (tt === 'evenodd') {
            const pickEven = evenCount >= oddCount;
            const c = pickEven ? evenCount : oddCount;
            return { label: pickEven ? 'EVEN (lead)' : 'ODD (lead)', count: c, total: digits.length, pct: (c / n) * 100, tone: pickEven ? 'pos' : 'neg' };
        }
        if (tt === 'overunder') {
            const pickOver = overCount >= underCount;
            const c = pickOver ? overCount : underCount;
            return { label: pickOver ? `OVER ${barrier} (lead)` : `UNDER ${barrier} (lead)`, count: c, total: digits.length, pct: (c / n) * 100, tone: pickOver ? 'pos' : 'neg' };
        }
        if (tt === 'matchesdiffers') {
            return { label: `MATCH ${barrier}`, count: matchCount, total: digits.length, pct: (matchCount / n) * 100, tone: 'match' };
        }
        if (tt === 'callput' || tt === 'callputequal' || tt === 'highlow') {
            const pickRise = rise_fall.rise >= rise_fall.fall;
            const c = pickRise ? rise_fall.rise : rise_fall.fall;
            const rfCnt = rise_fall.rise + rise_fall.fall;
            return { label: pickRise ? 'RISE (lead)' : 'FALL (lead)', count: c, total: rfCnt, pct: (c / rfTotal) * 100, tone: pickRise ? 'pos' : 'neg' };
        }
        return null;
    }, [contractType, tradeType, digits.length, evenCount, oddCount, overCount, underCount, matchCount, differCount, barrier, rise_fall, rfTotal]);

    const recent20 = digits.slice(-20);

    return (
        <div className='digit-analysis'>
            <div className='digit-analysis__head'>
                <div>
                    <strong>{localize('Digit Circles & Frequency Analysis')}</strong>
                    <span className='digit-analysis__sub'>
                        {symbol} · {digits.length} {localize('ticks')} · {localize('Barrier')}: <b>{barrier}</b>
                    </span>
                </div>
                <div className='digit-analysis__controls'>
                    <label>
                        <span>{localize('Ticks')}</span>
                        <select value={sample_size} onChange={e => setSampleSize(Number(e.target.value))}>
                            {SAMPLE_SIZES.map(n => (
                                <option key={n} value={n}>
                                    {n}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label>
                        <span>{localize('Barrier')}</span>
                        <select value={barrier} onChange={e => setBarrier(Number(e.target.value))}>
                            {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => (
                                <option key={d} value={d}>
                                    {d}
                                </option>
                            ))}
                        </select>
                    </label>
                    <button
                        type='button'
                        className='bot-terminal__link-btn'
                        onClick={() => setShowBars(prev => !prev)}
                    >
                        {show_bars ? localize('Hide Bars') : localize('Show Bars')}
                    </button>
                </div>
            </div>

            {/* Live Spot Price, Last Digit & Active Trade Type Frequency Strip */}
            <div className='digit-analysis__live-strip'>
                <div className='digit-live-tile'>
                    <span>{localize('Market Price')}</span>
                    <strong>{last_quote}</strong>
                </div>
                <div className='digit-live-tile digit-live-tile--digit'>
                    <span>{localize('Last Digit')}</span>
                    <strong>{currentDigit !== null ? currentDigit : '—'}</strong>
                </div>
                {activeTradeFreq && (
                    <div className={classNames('digit-live-tile', `digit-live-tile--${activeTradeFreq.tone}`)}>
                        <span>{localize('Trade Frequency')} · {activeTradeFreq.label}</span>
                        <strong>
                            {activeTradeFreq.pct.toFixed(1)}%
                            <small> ({activeTradeFreq.count}/{activeTradeFreq.total})</small>
                        </strong>
                    </div>
                )}
            </div>

            {error_msg && <div className='digit-analysis__error'>{error_msg}</div>}
            {is_loading && digits.length === 0 ? (
                <div className='digit-analysis__loading'>{localize('Loading live tick stream...')}</div>
            ) : (
                <>
                    {/* Legend */}
                    <div className='digit-analysis__legend'>
                        <span className='legend-dot legend-dot--first'>{localize('1st Highest')}</span>
                        <span className='legend-dot legend-dot--second'>{localize('2nd')}</span>
                        <span className='legend-dot legend-dot--third'>{localize('3rd')}</span>
                        <span className='legend-dot legend-dot--other'>{localize('Others')}</span>
                        <span className='legend-dot legend-dot--least'>{localize('Least')}</span>
                        <span className='legend-dot legend-dot--cursor'>{localize('Live Digit')}</span>
                    </div>

                    {/* 10 Digit Circles with Centered Rank Bar & Live Orange Cursor */}
                    <div className='digit-analysis__circles'>
                        {counts.map((cnt, digit) => {
                            const pct = (cnt / total) * 100;
                            const rank = rankByDigit[digit] || 'other';
                            const isCurrent = digit === currentDigit;
                            const isSelected = String(digit) === String(selectedPrediction) || digit === barrier;
                            const ringDeg = Math.min(360, (cnt / maxCount) * 360);
                            const barWidth = Math.max(18, Math.min(100, (cnt / maxCount) * 100));
                            return (
                                <div key={digit} className='digit-cell'>
                                    <button
                                        type='button'
                                        className={classNames('digit-circle', `digit-circle--${rank}`, {
                                            'digit-circle--current': isCurrent,
                                            'digit-circle--selected': isSelected,
                                        })}
                                        onClick={() => {
                                            setBarrier(digit);
                                            onSelectDigit?.(digit);
                                        }}
                                        title={localize('Click to set barrier & prediction to {{d}}', { d: digit })}
                                        style={{
                                            '--ring-pct': `${ringDeg}deg`,
                                        } as React.CSSProperties}
                                    >
                                        <span className='digit-circle__inner'>
                                            <strong className='digit-circle__num'>{digit}</strong>
                                            <small className='digit-circle__pct'>{pct.toFixed(1)}%</small>
                                            <em className='digit-circle__cnt'>{cnt}x</em>
                                        </span>
                                    </button>
                                    {/* Centered shaded bar directly below the circle */}
                                    <div className='digit-cell__bar-wrap'>
                                        <div className='digit-cell__bar-track'>
                                            <i
                                                className={classNames('digit-cell__bar-fill', `digit-cell__bar-fill--${rank}`)}
                                                style={{ width: `${barWidth}%` }}
                                            />
                                        </div>
                                    </div>
                                    {/* Live moving orange cursor on active current digit */}
                                    <div className='digit-cell__cursor-slot'>
                                        {isCurrent && <span className='digit-cell__cursor' aria-label='Active digit' />}
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    {/* Ratio Bars */}
                    <div className='digit-analysis__ratios'>
                        <div className='digit-ratio'>
                            <div className='digit-ratio__labels'>
                                <span className='is-pos'>EVEN {((evenCount / total) * 100).toFixed(1)}%</span>
                                <span className='is-neg'>ODD {((oddCount / total) * 100).toFixed(1)}%</span>
                            </div>
                            <div className='digit-ratio__bar'>
                                <i className='is-pos-bg' style={{ width: `${(evenCount / total) * 100}%` }} />
                            </div>
                        </div>

                        <div className='digit-ratio'>
                            <div className='digit-ratio__labels'>
                                <span className='is-pos'>
                                    OVER {barrier} ({((overCount / total) * 100).toFixed(1)}%)
                                </span>
                                <span className='is-neg'>
                                    UNDER {barrier} ({((underCount / total) * 100).toFixed(1)}%)
                                </span>
                            </div>
                            <div className='digit-ratio__bar'>
                                <i className='is-pos-bg' style={{ width: `${(overCount / total) * 100}%` }} />
                            </div>
                        </div>

                        <div className='digit-ratio'>
                            <div className='digit-ratio__labels'>
                                <span className='is-match'>
                                    MATCH {barrier} ({((matchCount / total) * 100).toFixed(1)}%)
                                </span>
                                <span className='is-diff'>
                                    DIFFER {barrier} ({((differCount / total) * 100).toFixed(1)}%)
                                </span>
                            </div>
                            <div className='digit-ratio__bar digit-ratio__bar--match'>
                                <i style={{ width: `${(matchCount / total) * 100}%` }} />
                            </div>
                        </div>

                        <div className='digit-ratio'>
                            <div className='digit-ratio__labels'>
                                <span className='is-pos'>RISE {((rise_fall.rise / rfTotal) * 100).toFixed(1)}%</span>
                                <span className='is-neg'>FALL {((rise_fall.fall / rfTotal) * 100).toFixed(1)}%</span>
                            </div>
                            <div className='digit-ratio__bar'>
                                <i className='is-pos-bg' style={{ width: `${(rise_fall.rise / rfTotal) * 100}%` }} />
                            </div>
                        </div>
                    </div>

                    {/* Beautiful Digits Distribution Bars Card */}
                    {show_bars && (
                        <DigitsDistributionBars
                            symbol={symbol}
                            digits={digits}
                            barrier={barrier}
                            spot={last_quote}
                            compact
                            onSelectDigit={d => {
                                setBarrier(d);
                                onSelectDigit?.(d);
                            }}
                        />
                    )}

                    {/* Last 20 Digits Tape */}
                    <div className='digit-analysis__tape'>
                        <span className='digit-analysis__tape-label'>{localize('Last 20')}:</span>
                        {recent20.map((d, i) => (
                            <span
                                key={`${i}-${d}`}
                                className={classNames('digit-chip', {
                                    'digit-chip--even': d % 2 === 0,
                                    'digit-chip--odd': d % 2 !== 0,
                                    'digit-chip--last': i === recent20.length - 1,
                                })}
                            >
                                {d}
                            </span>
                        ))}
                    </div>
                </>
            )}
        </div>
    );
};

export default DigitCirclesAnalysis;
