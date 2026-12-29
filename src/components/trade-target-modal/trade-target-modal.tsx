import React from 'react';
import classNames from 'classnames';
import { observer as globalObserver } from '@/external/bot-skeleton';
import { formatKes, useDisplayCurrency } from '@/utils/usd-kes-rate';
import { localize } from '@deriv-com/translations';
import './trade-target-modal.scss';

export type TTradeTargetPayload = {
    type: 'tp' | 'sl';
    profit: number;
    currency?: string;
    target?: number;
    reason?: string;
    runs?: number;
    wins?: number;
    losses?: number;
    onReset?: () => void;
};

export const TRADE_TARGET_EVENT = 'trade.target_result';

export const emitTradeTargetResult = (payload: TTradeTargetPayload) => {
    globalObserver.emit(TRADE_TARGET_EVENT, payload);
};

const CONFETTI_PIECES = Array.from({ length: 18 }, (_, i) => i);

const TradeTargetModal = () => {
    const [result, setResult] = React.useState<TTradeTargetPayload | null>(null);
    const { displayCurrency, rate: usdKesRate } = useDisplayCurrency();
    const lastFiredRef = React.useRef<number>(0);

    React.useEffect(() => {
        const handleResult = (payload: TTradeTargetPayload) => {
            if (!payload || (payload.type !== 'tp' && payload.type !== 'sl')) return;
            const now = Date.now();
            // Avoid double-triggering within 3 seconds from simultaneous Bot/Terminal detectors
            if (now - lastFiredRef.current < 3000) return;
            lastFiredRef.current = now;
            setResult(payload);
        };

        globalObserver.register(TRADE_TARGET_EVENT, handleResult);
        return () => {
            globalObserver.unregister(TRADE_TARGET_EVENT, handleResult);
        };
    }, []);

    React.useEffect(() => {
        if (!result) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setResult(null);
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [result]);

    if (!result) return null;

    const isTp = result.type === 'tp';
    const currency = result.currency || 'USD';
    const profit = Number(result.profit) || 0;
    const absAmount = Math.abs(profit);
    const sign = profit > 0 ? '+' : profit < 0 ? '-' : isTp ? '+' : '-';
    const isUsd = currency.toUpperCase() === 'USD';
    const showKesPrimary = isUsd && displayCurrency === 'KES';
    const kesValue = isUsd ? absAmount * usdKesRate : null;
    const hasStats =
        typeof result.runs === 'number' ||
        typeof result.wins === 'number' ||
        typeof result.losses === 'number';
    const winRate =
        typeof result.runs === 'number' && result.runs > 0 && typeof result.wins === 'number'
            ? ((result.wins / result.runs) * 100).toFixed(0)
            : null;

    return (
        <div
            className='veldra-target-overlay'
            role='dialog'
            aria-modal='true'
            aria-labelledby='veldra-target-title'
            onClick={() => setResult(null)}
        >
            <div
                className={classNames('veldra-target-card', {
                    'veldra-target-card--tp': isTp,
                    'veldra-target-card--sl': !isTp,
                })}
                onClick={e => e.stopPropagation()}
            >
                {isTp && (
                    <div className='veldra-target-confetti' aria-hidden='true'>
                        {CONFETTI_PIECES.map(i => (
                            <span
                                key={i}
                                className='veldra-target-confetti__piece'
                                style={
                                    {
                                        '--idx': i,
                                    } as React.CSSProperties
                                }
                            />
                        ))}
                    </div>
                )}

                <button
                    type='button'
                    className='veldra-target-card__close'
                    aria-label={localize('Close')}
                    onClick={() => setResult(null)}
                >
                    <svg width='16' height='16' viewBox='0 0 16 16' fill='none'>
                        <path
                            d='M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5'
                            stroke='currentColor'
                            strokeWidth='1.8'
                            strokeLinecap='round'
                        />
                    </svg>
                </button>

                <div className='veldra-target-card__icon'>
                    {isTp ? (
                        <svg width='36' height='36' viewBox='0 0 24 24' fill='none'>
                            <path
                                d='M7 4H17V9C17 11.7614 14.7614 14 12 14C9.23858 14 7 11.7614 7 9V4Z'
                                stroke='currentColor'
                                strokeWidth='1.9'
                                strokeLinejoin='round'
                            />
                            <path
                                d='M7 6H4.5C4.5 9 5.5 10.5 7.5 10.5M17 6H19.5C19.5 9 18.5 10.5 16.5 10.5'
                                stroke='currentColor'
                                strokeWidth='1.8'
                                strokeLinecap='round'
                            />
                            <path
                                d='M12 14V18M8.5 20H15.5M9.5 18H14.5'
                                stroke='currentColor'
                                strokeWidth='1.9'
                                strokeLinecap='round'
                            />
                        </svg>
                    ) : (
                        <svg width='36' height='36' viewBox='0 0 24 24' fill='none'>
                            <path
                                d='M12 3L4 6.5V11.5C4 16.5 7.4 20.6 12 22C16.6 20.6 20 16.5 20 11.5V6.5L12 3Z'
                                stroke='currentColor'
                                strokeWidth='1.9'
                                strokeLinejoin='round'
                            />
                            <path
                                d='M12 8.5V13M12 16.2H12.01'
                                stroke='currentColor'
                                strokeWidth='2.1'
                                strokeLinecap='round'
                            />
                        </svg>
                    )}
                </div>

                <span className='veldra-target-card__badge'>
                    {isTp ? localize('TAKE PROFIT HIT') : localize('STOP LOSS HIT')}
                </span>

                <h2 id='veldra-target-title' className='veldra-target-card__title'>
                    {isTp
                        ? localize('Congratulations!')
                        : localize('Risk Limit Reached')}
                </h2>

                <p className='veldra-target-card__subtitle'>
                    {result.reason ||
                        (isTp
                            ? localize('Your strategy locked in profit and stopped safely.')
                            : localize('Your stop loss protected your account and stopped the bot.'))}
                </p>

                <div className='veldra-target-card__amount-box'>
                    <span className='veldra-target-card__amount-label'>
                        {isTp
                            ? showKesPrimary
                                ? localize('KES PRINTED')
                                : localize('USD PRINTED')
                            : localize('SESSION LOSS')}
                    </span>
                    <strong className='veldra-target-card__amount'>
                        {showKesPrimary && kesValue !== null ? (
                            <>
                                {sign}
                                {kesValue.toLocaleString('en-KE', {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                })}{' '}
                                <span>KES</span>
                            </>
                        ) : (
                            <>
                                {sign}${absAmount.toFixed(2)} <span>{currency}</span>
                            </>
                        )}
                    </strong>
                    {kesValue !== null && (
                        <span className='veldra-target-card__kes'>
                            {showKesPrimary ? (
                                <>
                                    ≈ {sign}${absAmount.toFixed(2)} USD <small>(@ {usdKesRate.toFixed(2)})</small>
                                </>
                            ) : (
                                <>
                                    ≈ {sign}
                                    {formatKes(kesValue)} <small>(@ {usdKesRate.toFixed(2)})</small>
                                </>
                            )}
                        </span>
                    )}
                </div>

                {hasStats && (
                    <div className='veldra-target-card__stats'>
                        <div className='veldra-target-card__stat'>
                            <span>{localize('Runs')}</span>
                            <strong>{result.runs ?? 0}</strong>
                        </div>
                        <div className='veldra-target-card__stat is-win'>
                            <span>{localize('Wins')}</span>
                            <strong>{result.wins ?? 0}</strong>
                        </div>
                        <div className='veldra-target-card__stat is-loss'>
                            <span>{localize('Losses')}</span>
                            <strong>{result.losses ?? 0}</strong>
                        </div>
                        {winRate !== null && (
                            <div className='veldra-target-card__stat'>
                                <span>{localize('Win Rate')}</span>
                                <strong>{winRate}%</strong>
                            </div>
                        )}
                    </div>
                )}

                <div className='veldra-target-card__actions'>
                    {result.onReset && (
                        <button
                            type='button'
                            className='veldra-target-btn veldra-target-btn--ghost'
                            onClick={() => {
                                const fn = result.onReset;
                                setResult(null);
                                fn?.();
                            }}
                        >
                            {localize('Reset Stats')}
                        </button>
                    )}
                    <button
                        type='button'
                        className='veldra-target-btn veldra-target-btn--primary'
                        onClick={() => setResult(null)}
                    >
                        {isTp ? localize('Awesome, Close') : localize('Got It')}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default TradeTargetModal;
