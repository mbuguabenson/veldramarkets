import React from 'react';
import { formatMoney, getCurrencyDisplayCode } from '@/components/shared';
import { convertDisplayAmount, useDisplayCurrency } from '@/utils/usd-kes-rate';

type TMoneyProps = {
    amount: number | string;
    className: string;
    currency: string;
    has_sign: boolean;
    should_format: boolean;
    show_currency: boolean; // if true, append currency symbol
};

const Money = ({
    amount = 0,
    className,
    currency = 'USD',
    has_sign,
    should_format = true,
    show_currency = false,
}: Partial<TMoneyProps>) => {
    const { displayCurrency, rate } = useDisplayCurrency();
    const converted = convertDisplayAmount(amount, currency, displayCurrency, rate);
    const displayValue = converted.value;
    const displayCode = converted.currency;

    let sign = '';
    if (Number(displayValue) && (Number(displayValue) < 0 || has_sign)) {
        sign = Number(displayValue) > 0 ? '+' : '-';
    }

    const absVal = Math.abs(Number(displayValue));
    const final_amount = should_format
        ? displayCode === 'KES'
            ? absVal.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
            : formatMoney(displayCode, absVal, true, 0, 0)
        : absVal;

    return (
        <React.Fragment>
            <span>{has_sign && sign}</span>
            <span data-testid='dt_span' className={className}>
                {final_amount} {show_currency && getCurrencyDisplayCode(displayCode)}
            </span>
        </React.Fragment>
    );
};

export default React.memo(Money);
