import React from 'react';
import classNames from 'classnames';
import { TDisplayCurrency, useDisplayCurrency } from '@/utils/usd-kes-rate';
import { localize } from '@deriv-com/translations';
import './currency-converter.scss';

const OPTIONS: { code: TDisplayCurrency; label: string }[] = [
    { code: 'USD', label: 'US Dollar' },
    { code: 'KES', label: 'Kenyan Shilling' },
];

const CurrencyConverter = () => {
    const [isOpen, setIsOpen] = React.useState(false);
    const wrapperRef = React.useRef<HTMLDivElement>(null);
    const { displayCurrency, setDisplayCurrency, rate, source, isLoading, refresh } = useDisplayCurrency();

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

    return (
        <div className='veldra-cur' ref={wrapperRef}>
            <button
                type='button'
                className={classNames('veldra-cur__btn', {
                    'veldra-cur__btn--open': isOpen,
                    'veldra-cur__btn--kes': displayCurrency === 'KES',
                })}
                onClick={e => {
                    e.stopPropagation();
                    setIsOpen(prev => !prev);
                }}
                aria-haspopup='listbox'
                aria-expanded={isOpen}
                title={localize('Switch display currency (USD / KES)')}
            >
                <span className='veldra-cur__code'>{displayCurrency}</span>
                <svg className='veldra-cur__chev' width='11' height='11' viewBox='0 0 12 12' fill='none'>
                    <path
                        d='M2.5 4.5L6 8L9.5 4.5'
                        stroke='currentColor'
                        strokeWidth='1.7'
                        strokeLinecap='round'
                        strokeLinejoin='round'
                    />
                </svg>
            </button>

            {isOpen && (
                <div className='veldra-cur__menu' role='listbox' onClick={e => e.stopPropagation()}>
                    {OPTIONS.map(opt => {
                        const selected = opt.code === displayCurrency;
                        return (
                            <button
                                key={opt.code}
                                type='button'
                                role='option'
                                aria-selected={selected}
                                className={classNames('veldra-cur__opt', { 'is-selected': selected })}
                                onClick={() => {
                                    setDisplayCurrency(opt.code);
                                    setIsOpen(false);
                                }}
                            >
                                <strong>{opt.code}</strong>
                                <span>{opt.label}</span>
                            </button>
                        );
                    })}
                    <div className='veldra-cur__rate-row'>
                        <span>
                            1 USD = {rate.toFixed(2)} KES
                            {source === 'live' ? '' : source === 'cache' ? ' · cached' : ''}
                        </span>
                        <button
                            type='button'
                            className='veldra-cur__refresh'
                            disabled={isLoading}
                            onClick={() => refresh(true)}
                            title={localize('Refresh live rate')}
                        >
                            <svg
                                width='12'
                                height='12'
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
                </div>
            )}
        </div>
    );
};

export default CurrencyConverter;
