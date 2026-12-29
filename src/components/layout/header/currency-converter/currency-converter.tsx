import React from 'react';
import classNames from 'classnames';
import { MASKED_BALANCE, useBalanceVisibility } from '@/utils/balance-visibility';
import { formatKes, useUsdKesRate } from '@/utils/usd-kes-rate';
import { localize } from '@deriv-com/translations';
import './currency-converter.scss';

type TCurrencyConverterProps = {
    balance?: string | number;
    currency?: string;
};

const CurrencyConverter = ({ balance, currency = 'USD' }: TCurrencyConverterProps) => {
    const [isOpen, setIsOpen] = React.useState(false);
    const [direction, setDirection] = React.useState<'USD_TO_KES' | 'KES_TO_USD'>('USD_TO_KES');
    const [amount, setAmount] = React.useState('10');
    const [customInput, setCustomInput] = React.useState('');
    const wrapperRef = React.useRef<HTMLDivElement>(null);

    const { rate, source, isLoading, refresh, setCustomRate } = useUsdKesRate();
    const { isBalanceHidden } = useBalanceVisibility();

    React.useEffect(() => {
        if (!isOpen) return;
        const onClickOutside = (e: MouseEvent) => {
            if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setIsOpen(false);
        };
        document.addEventListener('mousedown', onClickOutside);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onClickOutside);
            document.removeEventListener('keydown', onKey);
        };
    }, [isOpen]);

    const numericBalance = typeof balance === 'string' ? parseFloat(balance.replace(/,/g, '')) : Number(balance ?? 0);
    const isUsdAccount = !currency || currency.toUpperCase() === 'USD';
    const hasBalance = Number.isFinite(numericBalance) && isUsdAccount;
    const balanceKes = hasBalance ? numericBalance * rate : 0;

    const numericAmount = parseFloat(amount);
    const safeAmount = Number.isFinite(numericAmount) && numericAmount >= 0 ? numericAmount : 0;
    const converted = direction === 'USD_TO_KES' ? safeAmount * rate : rate > 0 ? safeAmount / rate : 0;

    const handleSwap = () => {
        setDirection(prev => (prev === 'USD_TO_KES' ? 'KES_TO_USD' : 'USD_TO_KES'));
        if (safeAmount > 0) {
            setAmount(converted.toFixed(2));
        }
    };

    const handleApplyCustom = (e: React.FormEvent) => {
        e.preventDefault();
        const val = parseFloat(customInput);
        if (Number.isFinite(val) && val > 0) {
            setCustomRate(val);
            setCustomInput('');
        }
    };

    return (
        <div className='veldra-fx' ref={wrapperRef}>
            <button
                type='button'
                className={classNames('veldra-fx__trigger', { 'veldra-fx__trigger--open': isOpen })}
                onClick={e => {
                    e.stopPropagation();
                    setIsOpen(prev => !prev);
                }}
                title={localize('USD / KES Currency Converter')}
                aria-expanded={isOpen}
            >
                <span className='veldra-fx__pair'>USD/KES</span>
                <span className='veldra-fx__rate'>{rate.toFixed(2)}</span>
                {hasBalance && (
                    <span className='veldra-fx__eq'>
                        {isBalanceHidden ? MASKED_BALANCE : `≈ ${Math.round(balanceKes).toLocaleString('en-KE')} KES`}
                    </span>
                )}
                <svg className='veldra-fx__chev' width='10' height='10' viewBox='0 0 12 12' fill='none'>
                    <path
                        d='M2.5 4.5L6 8L9.5 4.5'
                        stroke='currentColor'
                        strokeWidth='1.6'
                        strokeLinecap='round'
                        strokeLinejoin='round'
                    />
                </svg>
            </button>

            {isOpen && (
                <div className='veldra-fx__popover' onClick={e => e.stopPropagation()}>
                    <div className='veldra-fx__head'>
                        <div>
                            <strong>{localize('USD ↔ KES Converter')}</strong>
                            <small>
                                1 USD = {rate.toFixed(2)} KES ·{' '}
                                {source === 'custom'
                                    ? localize('Custom')
                                    : source === 'live'
                                      ? localize('Live')
                                      : source === 'cache'
                                        ? localize('Cached')
                                        : localize('Est.')}
                            </small>
                        </div>
                        <button
                            type='button'
                            className='veldra-fx__refresh'
                            onClick={() => refresh(true)}
                            disabled={isLoading}
                            title={localize('Refresh live rate')}
                        >
                            <svg
                                width='14'
                                height='14'
                                viewBox='0 0 24 24'
                                fill='none'
                                className={classNames({ 'is-spin': isLoading })}
                            >
                                <path
                                    d='M20 12a8 8 0 1 1-2.34-5.66L20 8.5M20 4v4.5h-4.5'
                                    stroke='currentColor'
                                    strokeWidth='2'
                                    strokeLinecap='round'
                                    strokeLinejoin='round'
                                />
                            </svg>
                        </button>
                    </div>

                    {hasBalance && (
                        <div className='veldra-fx__acct-summary'>
                            <span>{localize('Account Balance')}</span>
                            <strong>
                                {isBalanceHidden
                                    ? `${MASKED_BALANCE} KES`
                                    : formatKes(balanceKes)}
                            </strong>
                        </div>
                    )}

                    <div className='veldra-fx__calc'>
                        <label className='veldra-fx__input-box'>
                            <span>{direction === 'USD_TO_KES' ? 'USD' : 'KES'}</span>
                            <input
                                type='number'
                                min='0'
                                step='any'
                                value={amount}
                                onChange={e => setAmount(e.target.value)}
                                placeholder='0.00'
                            />
                        </label>
                        <button
                            type='button'
                            className='veldra-fx__swap'
                            onClick={handleSwap}
                            title={localize('Swap USD / KES')}
                            aria-label={localize('Swap currencies')}
                        >
                            ⇄
                        </button>
                        <div className='veldra-fx__result-box'>
                            <span>{direction === 'USD_TO_KES' ? 'KES' : 'USD'}</span>
                            <strong>
                                {direction === 'USD_TO_KES'
                                    ? converted.toLocaleString('en-KE', {
                                          minimumFractionDigits: 2,
                                          maximumFractionDigits: 2,
                                      })
                                    : `$${converted.toFixed(2)}`}
                            </strong>
                        </div>
                    </div>

                    <form className='veldra-fx__custom' onSubmit={handleApplyCustom}>
                        <input
                            type='number'
                            min='1'
                            step='0.01'
                            value={customInput}
                            onChange={e => setCustomInput(e.target.value)}
                            placeholder={localize('Custom rate (e.g. 130.5)')}
                        />
                        <button type='submit' disabled={!customInput}>
                            {localize('Set')}
                        </button>
                        {source === 'custom' && (
                            <button
                                type='button'
                                className='is-reset'
                                onClick={() => {
                                    setCustomRate(null);
                                    refresh(true);
                                }}
                            >
                                {localize('Auto')}
                            </button>
                        )}
                    </form>
                </div>
            )}
        </div>
    );
};

export default CurrencyConverter;
