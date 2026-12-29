import React from 'react';

const BALANCE_HIDDEN_KEY = 'veldra_hide_balance';
const BALANCE_EVENT = 'veldra:balance-visibility';
export const MASKED_BALANCE = '••••••';

const readBalanceHidden = (): boolean => {
    try {
        return localStorage.getItem(BALANCE_HIDDEN_KEY) === '1';
    } catch {
        return false;
    }
};

export const useBalanceVisibility = () => {
    const [isBalanceHidden, setHiddenState] = React.useState<boolean>(readBalanceHidden);

    const setBalanceHidden = React.useCallback((hidden: boolean) => {
        try {
            localStorage.setItem(BALANCE_HIDDEN_KEY, hidden ? '1' : '0');
        } catch {
            // ignore
        }
        setHiddenState(hidden);
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new Event(BALANCE_EVENT));
        }
    }, []);

    const toggleBalanceVisibility = React.useCallback(() => {
        setBalanceHidden(!readBalanceHidden());
    }, [setBalanceHidden]);

    React.useEffect(() => {
        const sync = () => setHiddenState(readBalanceHidden());
        window.addEventListener(BALANCE_EVENT, sync);
        window.addEventListener('storage', sync);
        return () => {
            window.removeEventListener(BALANCE_EVENT, sync);
            window.removeEventListener('storage', sync);
        };
    }, []);

    return { isBalanceHidden, setBalanceHidden, toggleBalanceVisibility };
};
