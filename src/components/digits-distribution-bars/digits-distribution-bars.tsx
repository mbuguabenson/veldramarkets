// @ts-nocheck — integrates with vendored Deriv WebSocket instance
import React from 'react';
import classNames from 'classnames';
import { useLiveTickStream } from '@/utils/live-tick-stream';
import { localize } from '@deriv-com/translations';
import './digits-distribution-bars.scss';

type TDigitsDistributionBarsProps = {
    symbol: string;
    digits?: number[]; // optional external live stream (avoids extra subscription)
    barrier?: number;
    spot?: string;
    sampleSize?: number;
    onSelectDigit?: (digit: number) => void;
    compact?: boolean;
    title?: string;
};

const SAMPLE_OPTIONS = [50, 100, 250, 500, 1000];

const getLastDigit = (price: number, pipSize: number): number => {
    const str = price.toFixed(Math.max(0, pipSize));
    const n = parseInt(str.charAt(str.length - 1), 10);
    return Number.isFinite(n) ? n : 0;
};

const DigitsDistributionBars = ({
    symbol,
    digits: externalDigits,
    barrier: externalBarrier,
    spot: externalSpot,
    sampleSize: initialSampleSize = 100,
    onSelectDigit,
    compact = false,
    title,
}: TDigitsDistributionBarsProps) => {
    const isControlled = Array.isArray(externalDigits);
    const [sampleSize, setSampleSize] = React.useState(initialSampleSize);
    const [internalBarrier, setInternalBarrier] = React.useState<number>(externalBarrier ?? 4);
    const stream = useLiveTickStream(isControlled ? '' : symbol, sampleSize);

    React.useEffect(() => {
        if (typeof externalBarrier === 'number') {
            setInternalBarrier(externalBarrier);
        }
    }, [externalBarrier]);

    const digits = isControlled ? externalDigits : stream.digits.slice(-sampleSize);
    const spot = externalSpot ?? stream.lastQuote;
    const isLoading = isControlled ? false : stream.isLoading;
    const barrier = typeof externalBarrier === 'number' ? externalBarrier : internalBarrier;
    const total = digits.length || 1;

    const counts = React.useMemo(() => {
        const arr = Array(10).fill(0);
        digits.forEach(d => {
            if (d >= 0 && d <= 9) arr[d] += 1;
        });
        return arr;
    }, [digits]);

    const sorted = React.useMemo(
        () =>
            counts
                .map((cnt, digit) => ({ digit, cnt }))
                .sort((a, b) => (b.cnt !== a.cnt ? b.cnt - a.cnt : a.digit - b.digit)),
        [counts]
    );

    const rankByDigit = React.useMemo(() => {
        const map: Record<number, 'first' | 'second' | 'third' | 'least' | 'other'> = {};
        if (digits.length === 0) return map;
        sorted.forEach((entry, idx) => {
            if (idx === 0) map[entry.digit] = 'first';
            else if (idx === 1) map[entry.digit] = 'second';
            else if (idx === 2) map[entry.digit] = 'third';
            else if (idx === sorted.length - 1) map[entry.digit] = 'least';
            else map[entry.digit] = 'other';
        });
        return map;
    }, [digits.length, sorted]);

    const maxPct = Math.max(...counts.map(c => (c / total) * 100), 15);
    const scaleTop = Math.ceil(maxPct / 5) * 5;
    const baselineBottomPct = Math.min(92, (10 / scaleTop) * 100);
    const currentDigit = digits.length > 0 ? digits[digits.length - 1] : null;
    const hottest = sorted[0] || { digit: 0, cnt: 0 };
    const coldest = sorted[sorted.length - 1] || { digit: 0, cnt: 0 };
    const evenPct = (digits.filter(d => d % 2 === 0).length / total) * 100;
    const oddPct = 100 - evenPct;
    const overPct = (digits.filter(d => d > barrier).length / total) * 100;
    const underPct = (digits.filter(d => d < barrier).length / total) * 100;
    const matchPct = ((counts[barrier] || 0) / total) * 100;

    return (
        <section className={classNames('dd-bars-card', { 'dd-bars-card--compact': compact })}>
            <header className='dd-bars-card__head'>
                <div className='dd-bars-card__title-wrap'>
                    <strong>{title || localize('Digits Distribution')}</strong>
                    <span className='dd-bars-card__meta'>
                        <b>{symbol}</b>
                        {spot && spot !== '--' ? ` · ${spot}` : ''}
                        {` · ${digits.length} ${localize('ticks')}`}
                    </span>
                </div>
                <div className='dd-bars-card__controls'>
                    {!isControlled && (
                        <select
                            className='dd-bars-card__select'
                            value={sampleSize}
                            onChange={e => setSampleSize(Number(e.target.value))}
                            aria-label={localize('Sample ticks')}
                        >
                            {SAMPLE_OPTIONS.map(n => (
                                <option key={n} value={n}>
                                    {n} ticks
                                </option>
                            ))}
                        </select>
                    )}
                    <span className='dd-bars-card__chip dd-bars-card__chip--hot'>
                        HOT {hottest.digit} · {((hottest.cnt / total) * 100).toFixed(1)}%
                    </span>
                    <span className='dd-bars-card__chip dd-bars-card__chip--cold'>
                        COLD {coldest.digit} · {((coldest.cnt / total) * 100).toFixed(1)}%
                    </span>
                </div>
            </header>

            {isLoading && digits.length === 0 ? (
                <div className='dd-bars-card__empty'>{localize('Streaming digit distribution...')}</div>
            ) : (
                <>
                    <div className='dd-bars-chart'>
                        {/* 10% uniform expectation guide line */}
                        <div className='dd-bars-chart__baseline' style={{ bottom: `calc(${baselineBottomPct}% + 3.4rem)` }}>
                            <span>10% avg</span>
                        </div>

                        <div className='dd-bars-chart__cols'>
                            {counts.map((cnt, digit) => {
                                const pct = (cnt / total) * 100;
                                const heightPct = digits.length > 0 ? Math.max(6, (pct / scaleTop) * 100) : 6;
                                const rank = rankByDigit[digit] || 'other';
                                const isCurrent = digit === currentDigit;
                                const isBarrier = digit === barrier;

                                return (
                                    <button
                                        key={digit}
                                        type='button'
                                        className={classNames('dd-bar-col', `dd-bar-col--${rank}`, {
                                            'is-current': isCurrent,
                                            'is-barrier': isBarrier,
                                        })}
                                        onClick={() => {
                                            setInternalBarrier(digit);
                                            onSelectDigit?.(digit);
                                        }}
                                        title={localize('Digit {{d}}: {{p}}% ({{c}} hits) — Click to set barrier', {
                                            d: digit,
                                            p: pct.toFixed(1),
                                            c: cnt,
                                        })}
                                    >
                                        <span className='dd-bar-col__value'>{pct.toFixed(1)}%</span>
                                        <div className='dd-bar-col__track'>
                                            <div
                                                className='dd-bar-col__fill'
                                                style={{ height: `${heightPct}%` }}
                                            >
                                                <em className='dd-bar-col__cnt'>{cnt}</em>
                                            </div>
                                        </div>
                                        <span className='dd-bar-col__digit'>{digit}</span>
                                        <span className='dd-bar-col__cursor-slot'>
                                            {isCurrent && <i className='dd-bar-col__cursor' />}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <div className='dd-bars-stats'>
                        <div className='dd-stat-pill'>
                            <span>{localize('Even / Odd')}</span>
                            <strong>
                                <b className='is-green'>{evenPct.toFixed(1)}%</b> /{' '}
                                <b className='is-blue'>{oddPct.toFixed(1)}%</b>
                            </strong>
                        </div>
                        <div className='dd-stat-pill'>
                            <span>{localize('Over / Under')} {barrier}</span>
                            <strong>
                                <b className='is-green'>{overPct.toFixed(1)}%</b> /{' '}
                                <b className='is-red'>{underPct.toFixed(1)}%</b>
                            </strong>
                        </div>
                        <div className='dd-stat-pill'>
                            <span>{localize('Match / Differ')} {barrier}</span>
                            <strong>
                                <b className='is-yellow'>{matchPct.toFixed(1)}%</b> /{' '}
                                <b>{(100 - matchPct).toFixed(1)}%</b>
                            </strong>
                        </div>
                        <div className='dd-stat-pill'>
                            <span>{localize('Active Digit')}</span>
                            <strong className='is-orange'>
                                {currentDigit !== null ? currentDigit : '—'}
                            </strong>
                        </div>
                    </div>
                </>
            )}
        </section>
    );
};

export default DigitsDistributionBars;
