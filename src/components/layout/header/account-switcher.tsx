import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { addComma, getCurrencyDisplayCode, getDecimalPlaces } from '@/components/shared';
import Text from '@/components/shared_ui/text';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { isDemoAccount } from '@/utils/account-helpers';
import { MASKED_BALANCE, useBalanceVisibility } from '@/utils/balance-visibility';
import { convertDisplayAmount, useDisplayCurrency } from '@/utils/usd-kes-rate';
import { Localize, localize } from '@deriv-com/translations';
import { TAccountSwitcher } from './common/types';
import AccountInfoWrapper from './account-info-wrapper';
import './account-switcher.scss';

const AccountSwitcher = observer(({ activeAccount }: TAccountSwitcher) => {
    const [isOpen, setIsOpen] = useState(false);
    const wrapperRef = useRef<HTMLDivElement>(null);
    const { accountList, activeLoginid } = useApiBase();
    const { client, run_panel } = useStore() ?? {};
    const { isBalanceHidden, toggleBalanceVisibility } = useBalanceVisibility();
    const { displayCurrency, rate: usdKesRate } = useDisplayCurrency();

    const is_bot_running = run_panel?.is_running || api_base.is_running;
    const isSingleAccount = !accountList || accountList.length <= 1;

    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setIsOpen(false);
        };
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, []);

    const toggleDropdown = useCallback(() => {
        if (is_bot_running || isSingleAccount) return;
        setIsOpen(prev => !prev);
    }, [is_bot_running, isSingleAccount]);

    const handleAccountSelect = useCallback(
        (loginid: string) => {
            localStorage.setItem('active_loginid', loginid);
            client?.checkAndRegenerateWebSocket();
            setIsOpen(false);
        },
        [client]
    );

    const formattedAccounts = useMemo(() => {
        if (!accountList) return [];
        return accountList
            .map(account => {
                const converted = convertDisplayAmount(account.balance ?? 0, account.currency, displayCurrency, usdKesRate);
                const decimals = converted.currency === 'KES' ? 2 : getDecimalPlaces(account.currency);
                return {
                    loginid: account.loginid,
                    currency: account.currency,
                    displayCode: converted.currency,
                    balance: addComma(Number(converted.value).toFixed(decimals)),
                    isVirtual: isDemoAccount(account.loginid),
                    isActive: account.loginid === activeLoginid,
                };
            })
            .sort((a, b) => (a.isActive ? -1 : b.isActive ? 1 : 0));
    }, [accountList, activeLoginid, displayCurrency, usdKesRate]);

    if (!activeAccount) return null;

    const { currency, isVirtual, balance } = activeAccount;
    const activeConverted = convertDisplayAmount(balance ?? 0, currency, displayCurrency, usdKesRate);
    const activeDisplayCode = activeConverted.currency;
    const activeDisplayBalance = addComma(
        Number(activeConverted.value).toFixed(activeDisplayCode === 'KES' ? 2 : getDecimalPlaces(currency))
    );
    const showChevron = !isSingleAccount && !is_bot_running;

    return (
        <div className='acc-info__wrapper' ref={wrapperRef}>
            <AccountInfoWrapper>
                <div
                    data-testid='dt_acc_info'
                    id='dt_core_account-info_acc-info'
                    role={showChevron ? 'button' : undefined}
                    tabIndex={showChevron ? 0 : -1}
                    aria-expanded={showChevron ? isOpen : undefined}
                    aria-haspopup={showChevron ? 'listbox' : undefined}
                    className={classNames('acc-info', {
                        'acc-info--is-virtual': isVirtual,
                        'acc-info--interactive': showChevron,
                    })}
                    onClick={toggleDropdown}
                    onKeyDown={e => {
                        if (showChevron && (e.key === 'Enter' || e.key === ' ')) {
                            e.preventDefault();
                            toggleDropdown();
                        }
                    }}
                >
                    <span className='acc-info__id' aria-hidden='true'></span>
                    <div className='acc-info__content'>
                        <div className='acc-info__account-type-header'>
                            <Text as='p' size='xs' className='acc-info__account-type'>
                                {isVirtual ? (
                                    <Localize i18n_default_text='Demo account' />
                                ) : (
                                    <Localize i18n_default_text='Real account' />
                                )}
                            </Text>
                            {showChevron && (
                                <span
                                    className={classNames('acc-info__select-arrow', {
                                        'acc-info__select-arrow--invert': isOpen,
                                    })}
                                >
                                    <svg width='12' height='12' viewBox='0 0 12 12' fill='none'>
                                        <path
                                            d='M2 4L6 8L10 4'
                                            stroke='currentColor'
                                            strokeWidth='1.5'
                                            strokeLinecap='round'
                                            strokeLinejoin='round'
                                        />
                                    </svg>
                                </span>
                            )}
                        </div>
                        {(typeof balance !== 'undefined' || !currency) && (
                            <div className='acc-info__balance-section'>
                                <p
                                    data-testid='dt_balance'
                                    className={classNames('acc-info__balance', {
                                        'acc-info__balance--no-currency': !currency && !isVirtual,
                                    })}
                                >
                                    {!currency ? (
                                        <Localize i18n_default_text='No currency assigned' />
                                    ) : isBalanceHidden ? (
                                        `${MASKED_BALANCE} ${getCurrencyDisplayCode(activeDisplayCode)}`
                                    ) : (
                                        `${activeDisplayBalance} ${getCurrencyDisplayCode(activeDisplayCode)}`
                                    )}
                                </p>
                                {currency && (
                                    <button
                                        type='button'
                                        className='acc-info__eye-btn'
                                        aria-label={isBalanceHidden ? localize('Show balance') : localize('Hide balance')}
                                        title={isBalanceHidden ? localize('Show balance') : localize('Hide balance')}
                                        onClick={e => {
                                            e.stopPropagation();
                                            toggleBalanceVisibility();
                                        }}
                                        onKeyDown={e => {
                                            if (e.key === 'Enter' || e.key === ' ') {
                                                e.stopPropagation();
                                            }
                                        }}
                                    >
                                        {isBalanceHidden ? (
                                            <svg width='15' height='15' viewBox='0 0 24 24' fill='none'>
                                                <path
                                                    d='M3 3l18 18M10.58 10.58a2 2 0 0 0 2.84 2.84M9.88 5.09A10.94 10.94 0 0 1 12 4.88c5 0 9.27 3.11 11 7.5a11.8 11.8 0 0 1-4.12 5.21M6.61 6.61A11.86 11.86 0 0 0 1 12.38c1.73 4.39 6 7.5 11 7.5 1.85 0 3.6-.42 5.16-1.17'
                                                    stroke='currentColor'
                                                    strokeWidth='1.9'
                                                    strokeLinecap='round'
                                                    strokeLinejoin='round'
                                                />
                                            </svg>
                                        ) : (
                                            <svg width='15' height='15' viewBox='0 0 24 24' fill='none'>
                                                <path
                                                    d='M1 12s4-7.5 11-7.5S23 12 23 12s-4 7.5-11 7.5S1 12 1 12Z'
                                                    stroke='currentColor'
                                                    strokeWidth='1.9'
                                                    strokeLinecap='round'
                                                    strokeLinejoin='round'
                                                />
                                                <circle cx='12' cy='12' r='3' stroke='currentColor' strokeWidth='1.9' />
                                            </svg>
                                        )}
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            </AccountInfoWrapper>
            {isOpen && (
                <div className='acc-dropdown' role='listbox'>
                    {formattedAccounts.map(account => (
                        <div
                            key={account.loginid}
                            role='option'
                            aria-selected={account.isActive}
                            tabIndex={0}
                            className={classNames('acc-dropdown__account', {
                                'acc-dropdown__account--selected': account.isActive,
                                'acc-dropdown__account--virtual': account.isVirtual,
                            })}
                            onClick={() => !account.isActive && handleAccountSelect(account.loginid)}
                            onKeyDown={e => {
                                if (!account.isActive && (e.key === 'Enter' || e.key === ' ')) {
                                    e.preventDefault();
                                    handleAccountSelect(account.loginid);
                                }
                            }}
                        >
                            <Text
                                size='xxxs'
                                className={classNames('acc-dropdown__account-type', {
                                    'acc-dropdown__account-type--virtual': account.isVirtual,
                                })}
                            >
                                {account.isVirtual ? (
                                    <Localize i18n_default_text='Demo account' />
                                ) : (
                                    <Localize i18n_default_text='Real account' />
                                )}
                            </Text>
                            <Text size='xs' weight='bold' className='acc-dropdown__balance'>
                                {account.currency ? (
                                    isBalanceHidden ? (
                                        `${MASKED_BALANCE} ${getCurrencyDisplayCode(account.displayCode)}`
                                    ) : (
                                        `${account.balance} ${getCurrencyDisplayCode(account.displayCode)}`
                                    )
                                ) : (
                                    <Localize i18n_default_text='No currency assigned' />
                                )}
                            </Text>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
});

export default AccountSwitcher;
