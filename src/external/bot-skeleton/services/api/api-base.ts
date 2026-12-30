// @ts-nocheck — vendored bot code with known upstream type gaps; see AGENTS.md
/* [AI] - Analytics removed - utility functions moved to @/utils/account-helpers */
import { getAccountId, getAccountType, isDemoAccount, removeUrlParameter } from '@/utils/account-helpers';
/* [/AI] */
import CommonStore from '@/stores/common-store';
import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import { TAuthData } from '@/types/api-types';
import { clearAuthData } from '@/utils/auth-utils';
import { handleBackendError, isBackendError } from '@/utils/error-handler';
import { activeSymbolsProcessorService } from '../../../../services/active-symbols-processor.service';
import { observer as globalObserver } from '../../utils/observer';
import { doUntilDone, socket_state } from '../tradeEngine/utils/helpers';
import {
    CONNECTION_STATUS,
    setAccountList,
    setAuthData,
    setConnectionStatus,
    setIsAuthorized,
    setIsAuthorizing,
} from './observables/connection-status-stream';
import ApiHelpers from './api-helpers';
import { generateDerivApiInstance, V2GetActiveAccountId } from './appId';
import { emitConnectionRestored, getReconnectDelay } from './connection-bus';
import chart_api from './chart-api';

type CurrentSubscription = {
    id: string;
    unsubscribe: () => void;
};

type SubscriptionPromise = Promise<{
    subscription: CurrentSubscription;
}>;

type TApiBaseApi = {
    connection: {
        readyState: keyof typeof socket_state;
        addEventListener: (event: string, callback: () => void) => void;
        removeEventListener: (event: string, callback: () => void) => void;
    };
    send: (data: unknown) => void;
    disconnect: () => void;
    authorize: (token: string) => Promise<{ authorize: TAuthData; error: unknown }>;

    onMessage: () => {
        subscribe: (callback: (message: unknown) => void) => {
            unsubscribe: () => void;
        };
    };
} & ReturnType<typeof generateDerivApiInstance>;

class APIBase {
    api: TApiBaseApi | null = null;
    token: string = '';
    account_id: string = '';
    pip_sizes = {};
    account_info = {};
    is_running = false;
    subscriptions: CurrentSubscription[] = [];
    time_interval: ReturnType<typeof setInterval> | null = null;
    has_active_symbols = false;
    is_stopping = false;
    active_symbols: any[] = [];
    current_auth_subscriptions: SubscriptionPromise[] = [];
    is_authorized = false;
    active_symbols_promise: Promise<any[] | undefined> | null = null;
    common_store: CommonStore | undefined;
    reconnection_attempts: number = 0;
    reconnect_timer: ReturnType<typeof setTimeout> | null = null;
    focus_reconnect_timer: ReturnType<typeof setTimeout> | null = null;
    init_promise: Promise<void> | null = null;
    has_connected = false;
    has_started = false;
    detachSocket: (() => void) | null = null;

    // Constants for timeouts - extracted magic numbers for better maintainability
    private readonly ACTIVE_SYMBOLS_TIMEOUT_MS = 10000; // 10 seconds
    private readonly ENRICHMENT_TIMEOUT_MS = 10000; // 10 seconds

    unsubscribeAllSubscriptions = () => {
        this.current_auth_subscriptions?.forEach(subscription_promise => {
            subscription_promise.then(({ subscription }) => {
                if (subscription?.id) {
                    if (this.api?.connection.readyState === 1) {
                        Promise.resolve(this.api.send({ forget: subscription.id })).catch(() => {});
                    }
                }
            }).catch(() => {});
        });
        this.current_auth_subscriptions = [];
    };

    async onsocketopen() {
        setConnectionStatus(CONNECTION_STATUS.OPENED);

        const currentClientStore = globalObserver.getState('client.store');
        if (currentClientStore) {
            currentClientStore.setIsAccountRegenerating(false);
        }

        this.is_authorized = false;
        await this.handleTokenExchangeIfNeeded();

        // Logged in but not authorised: the failure path below has already dealt with it.
        if (getAccountId() && !this.is_authorized) return;

        this.reconnection_attempts = 0;
        if (this.has_connected) emitConnectionRestored();
        this.has_connected = true;
    }

    private async handleTokenExchangeIfNeeded() {
        const urlParams = new URLSearchParams(window.location.search);
        const account_id = urlParams.get('account_id');
        const accountType = urlParams.get('account_type');

        if (account_id) {
            localStorage.setItem('active_loginid', account_id);
            // Remove account_id from URL after storing
            removeUrlParameter('account_id');
        }
        if (accountType) {
            localStorage.setItem('account_type', accountType);
            // Remove account_type from URL after storing
            removeUrlParameter('account_type');
        }

        // Check if we have an account_id from URL or localStorage
        let activeAccountId: string | null = getAccountId();

        // If no account_id in localStorage, check sessionStorage for accounts
        if (!activeAccountId) {
            try {
                const storedAccounts = sessionStorage.getItem('deriv_accounts');
                if (storedAccounts) {
                    const accounts = JSON.parse(storedAccounts);
                    if (accounts && accounts.length > 0 && accounts[0].account_id) {
                        // Use the first account as default
                        const accountId = accounts[0].account_id as string;
                        activeAccountId = accountId;
                        localStorage.setItem('active_loginid', accountId);

                        // Set account type based on account_id prefix
                        const isDemo = accountId.startsWith('VRT') || accountId.startsWith('VRTC');
                        localStorage.setItem('account_type', isDemo ? 'demo' : 'real');
                    }
                }
            } catch (error) {
                console.error('[APIBase] Error reading accounts from sessionStorage:', error);
            }
        }

        // Now proceed with normal authorization if we have an account_id
        if (activeAccountId) {
            setIsAuthorizing(true);
            await this.authorizeAndSubscribe();
        }
    }

    onsocketclose() {
        setConnectionStatus(CONNECTION_STATUS.CLOSED);
        this.scheduleReconnect();
    }

    /** Retries with growing delays (1s, 2s, 4s ... 30s). A network problem never logs the user out. */
    scheduleReconnect() {
        if (this.reconnect_timer) return;
        const delay = getReconnectDelay(this.reconnection_attempts);
        this.reconnection_attempts += 1;
        this.reconnect_timer = setTimeout(() => {
            this.reconnect_timer = null;
            this.init(true).catch(error => {
                console.error('[APIBase] Reconnect failed:', error);
                this.scheduleReconnect();
            });
        }, delay);
    }

    attachSocket(api: TApiBaseApi) {
        const socket = api.connection;
        const onOpen = () => this.onsocketopen();
        const onClose = () => {
            this.detachSocket?.();
            this.onsocketclose();
        };
        socket.addEventListener('open', onOpen);
        socket.addEventListener('close', onClose);
        this.detachSocket = () => {
            socket.removeEventListener('open', onOpen);
            socket.removeEventListener('close', onClose);
            this.detachSocket = null;
        };
        // A shared socket may already be open, in which case "open" will not fire again.
        if ((socket.readyState as number) === 1) onOpen();
    }

    async init(force_create_connection = false) {
        if (this.init_promise && !force_create_connection) {
            return this.init_promise;
        }
        const run = async () => {
            this.has_started = true;
            this.toggleRunButton(true);

            if (this.reconnect_timer) {
                clearTimeout(this.reconnect_timer);
                this.reconnect_timer = null;
            }

            const existingState = this.api?.connection?.readyState as number | undefined;
            const isConnectingOrOpen = existingState === 0 || existingState === 1;

            // Reuse an existing connecting or open socket unless explicitly forced
            if (!force_create_connection && this.api && isConnectingOrOpen) {
                this.reconnection_attempts = 0;
                this.initEventListeners();
                return;
            }

            if (this.api) {
                this.unsubscribeAllSubscriptions();
            }

            // A deliberate (non-forced) init starts the retry delays again
            if (!force_create_connection) {
                this.reconnection_attempts = 0;
            }

            if (!this.api || existingState !== 1 || force_create_connection) {
                if (this.api?.connection) {
                    ApiHelpers.disposeInstance();
                    setConnectionStatus(CONNECTION_STATUS.CLOSED);
                    // Detach first, so that closing on purpose does not trigger another reconnect
                    this.detachSocket?.();
                    this.api.disconnect();
                }

                try {
                    this.api = await generateDerivApiInstance(force_create_connection);
                } catch (error) {
                    console.error('[APIBase] Could not connect:', error);
                    this.scheduleReconnect();
                    return;
                }

                this.detachSocket?.();
                this.attachSocket(this.api as TApiBaseApi);

                // Store the current account ID used for this WebSocket connection
                // This will be used to check if we need to regenerate the connection when the tab becomes active
                const currentClientStore = globalObserver.getState('client.store');
                if (currentClientStore) {
                    const active_login_id = getAccountId();
                    if (active_login_id) {
                        currentClientStore.setWebSocketLoginId(active_login_id);
                    }
                }
            }

            const hasAccountID = V2GetActiveAccountId();

            if (!this.has_active_symbols && !hasAccountID) {
                this.active_symbols_promise = this.getActiveSymbols().then(() => undefined);
            }

            this.initEventListeners();

            if (this.time_interval) clearInterval(this.time_interval);
            this.time_interval = null;

            chart_api.init().catch(error => console.error('[APIBase] Chart connection failed:', error));
        };

        const p = run().finally(() => {
            if (this.init_promise === p) {
                this.init_promise = null;
            }
        });
        this.init_promise = p;
        return p;
    }

    getConnectionStatus() {
        if (this.api?.connection) {
            const ready_state = this.api.connection.readyState;
            return socket_state[ready_state as keyof typeof socket_state] || 'Unknown';
        }
        return 'Socket not initialized';
    }

    terminate() {
        if (this.reconnect_timer) {
            clearTimeout(this.reconnect_timer);
            this.reconnect_timer = null;
        }
        if (this.focus_reconnect_timer) {
            clearTimeout(this.focus_reconnect_timer);
            this.focus_reconnect_timer = null;
        }
        if (typeof window !== 'undefined') {
            window.removeEventListener('online', this.reconnectIfNotConnected);
            window.removeEventListener('focus', this.reconnectIfNotConnected);
        }
        this.detachSocket?.();
        if (this.api) this.api.disconnect();
    }

    initEventListeners() {
        if (typeof window !== 'undefined') {
            window.addEventListener('online', this.reconnectIfNotConnected);
            window.addEventListener('focus', this.reconnectIfNotConnected);
        }
    }

    async createNewInstance(account_id: string) {
        if (this.account_id !== account_id) {
            await this.init();
        }
    }

    reconnectIfNotConnected = () => {
        if (!this.has_started || this.init_promise) return;
        const state = this.api?.connection?.readyState as number | undefined;
        // Skip if socket is already CONNECTING (0) or OPEN (1)
        if (state === 0 || state === 1) return;
        if (this.focus_reconnect_timer) return;
        this.focus_reconnect_timer = setTimeout(() => {
            this.focus_reconnect_timer = null;
            if (!this.has_started || this.init_promise) return;
            const currentState = this.api?.connection?.readyState as number | undefined;
            if (!this.api || (currentState !== undefined && currentState > 1)) {
                this.reconnection_attempts = 0;
                this.init(true).catch(() => this.scheduleReconnect());
            }
        }, 750);
    };

    async authorizeAndSubscribe() {
        if (!this.api) return;

        this.account_id = getAccountId() || '';
        setIsAuthorizing(true);

        try {
            const { balance, error } = await this.api.balance();

            if (error) {
                const errorMessage = isBackendError(error)
                    ? handleBackendError(error)
                    : error.message || 'Authorization failed';

                // Authorization error
                console.error('Authorization error:', errorMessage);

                setIsAuthorizing(false);
                return { ...error, localizedMessage: errorMessage };
            }

            this.account_info = {
                balance: balance?.balance,
                currency: balance?.currency,
                loginid: balance?.loginid,
            };
            this.token = balance?.loginid;

            const account_type = getAccountType(balance?.loginid);
            const currentAccount = balance?.loginid
                ? {
                      balance: balance.balance,
                      currency: balance.currency || 'USD',
                      is_virtual: account_type === 'real' ? 0 : 1,
                      loginid: balance.loginid,
                  }
                : null;

            // Build full account list from sessionStorage (populated during OAuth flow)
            // Falls back to just the current account if sessionStorage has no data
            const storedAccounts = DerivWSAccountsService.getStoredAccounts();
            const accountList =
                storedAccounts && storedAccounts.length > 0
                    ? storedAccounts
                          .filter(a => !a.status || a.status === 'active')
                          .map(a => ({
                              balance: parseFloat(a.balance) || 0,
                              currency: a.currency || 'USD',
                              is_virtual: a.account_type === 'demo' ? 1 : 0,
                              loginid: a.account_id,
                          }))
                    : currentAccount
                      ? [currentAccount]
                      : [];

            setAccountList(accountList); // Observable stream
            setAuthData({
                balance: balance?.balance,
                currency: balance?.currency,
                loginid: balance?.loginid,
                is_virtual: account_type === 'real' ? 0 : 1,
                account_list: accountList,
            });

            // // Set account_type in localStorage based on loginid prefix using centralized utility
            const loginid = balance?.loginid || '';
            const isDemo = isDemoAccount(loginid);

            if (isDemo) {
                localStorage.setItem('account_type', 'demo');
            } else {
                localStorage.setItem('account_type', 'real');
            }

            globalObserver.emit('api.authorize', {
                account_list: accountList,
                current_account: {
                    loginid: balance?.loginid,
                    currency: balance?.currency || 'USD',
                    is_virtual: account_type === 'real' ? 0 : 1,
                    balance: typeof balance?.balance === 'number' ? balance.balance : undefined,
                },
            });

            // Update the WebSocket login ID in the client store
            const currentClientStore = globalObserver.getState('client.store');
            if (currentClientStore && balance?.loginid) {
                currentClientStore.setWebSocketLoginId(balance.loginid);
            }

            setIsAuthorized(true);
            this.is_authorized = true;
            localStorage.setItem('client_account_details', JSON.stringify(accountList));
            localStorage.setItem('client.country', balance?.country);

            if (balance?.loginid) {
                localStorage.setItem('active_loginid', balance.loginid);
            }

            if (this.has_active_symbols) {
                this.toggleRunButton(false);
            } else {
                this.active_symbols_promise = this.getActiveSymbols();
            }
            this.subscribe();
        } catch (e) {
            this.is_authorized = false;
            const code = (e as any)?.error?.code ?? (e as any)?.code;
            if (['InvalidToken', 'DisabledClient', 'AccountDisabled'].includes(code)) {
                clearAuthData();
                setIsAuthorized(false);
                globalObserver.emit('Error', e);
            } else if (code === 'AuthorizationRequired') {
                // Public fallback socket or expired session: clear stale login silently without looping
                clearAuthData();
                setIsAuthorized(false);
            } else {
                // Temporary failure: keep the login and try again on a fresh connection
                console.error('[APIBase] Authorization failed, will retry:', e);
                this.detachSocket?.();
                this.api?.disconnect();
                this.scheduleReconnect();
            }
        } finally {
            setIsAuthorizing(false);
        }
    }

    async subscribe() {
        const subscribeToStream = (streamName: string) => {
            return doUntilDone(
                () => {
                    const subscription = this.api?.send({
                        [streamName]: 1,
                        subscribe: 1,
                    });

                    if (subscription) {
                        this.current_auth_subscriptions.push(subscription);
                    }
                    return subscription;
                },
                [],
                this
            );
        };

        const streamsToSubscribe = ['balance', 'transaction', 'proposal_open_contract'];

        await Promise.all(streamsToSubscribe.map(subscribeToStream));
    }

    getActiveSymbols = async () => {
        if (!this.api) {
            throw new Error('API connection not available for fetching active symbols');
        }

        try {
            // Add timeout to prevent hanging
            const timeout = new Promise((_, reject) =>
                setTimeout(() => reject(new Error('Active symbols fetch timeout')), this.ACTIVE_SYMBOLS_TIMEOUT_MS)
            );

            const activeSymbolsPromise = doUntilDone(() => this.api?.send({ active_symbols: 'brief' }), [], this);

            const apiResult = await Promise.race([activeSymbolsPromise, timeout]);

            const { active_symbols = [], error = {} } = apiResult as any;

            if (error && Object.keys(error).length > 0) {
                throw new Error(`Active symbols API error: ${error.message || 'Unknown error'}`);
            }

            if (!active_symbols.length) {
                throw new Error('No active symbols received from API');
            }

            this.has_active_symbols = true;

            // Process active symbols using the dedicated service with fallback
            try {
                const enrichmentTimeout = new Promise<never>((_, reject) =>
                    setTimeout(() => reject(new Error('Enrichment timeout')), this.ENRICHMENT_TIMEOUT_MS)
                );

                const enrichmentPromise = activeSymbolsProcessorService.processActiveSymbols(active_symbols);
                const processedResult = await Promise.race([enrichmentPromise, enrichmentTimeout]);

                this.active_symbols = processedResult.enrichedSymbols;
                this.pip_sizes = processedResult.pipSizes;
            } catch (enrichmentError) {
                console.warn('Symbol enrichment failed, using raw symbols:', enrichmentError);
                // Fallback to raw symbols if enrichment fails
                this.active_symbols = active_symbols;
                this.pip_sizes = {};
            }

            this.toggleRunButton(false);
            return this.active_symbols;
        } catch (error) {
            console.error('Failed to fetch and process active symbols:', error);
            throw error;
        }
    };

    toggleRunButton = (toggle: boolean) => {
        const run_button = document.querySelector('#db-animation__run-button');
        if (!run_button) return;
        (run_button as HTMLButtonElement).disabled = toggle;
    };

    setIsRunning(toggle = false) {
        this.is_running = toggle;
    }

    pushSubscription(subscription: CurrentSubscription) {
        this.subscriptions.push(subscription);
    }

    clearSubscriptions() {
        this.subscriptions.forEach(s => s.unsubscribe());
        this.subscriptions = [];

        // Resetting timeout resolvers using the actual stored timer handle (not the array index)
        const global_timeouts = globalObserver.getState('global_timeouts') ?? [];

        Object.values(global_timeouts).forEach(
            (timeout: ReturnType<typeof setTimeout> | { timer?: ReturnType<typeof setTimeout>; cancel?: () => void }) => {
            if (typeof timeout === 'number') {
                clearTimeout(timeout);
            } else if (timeout && typeof timeout === 'object' && 'timer' in timeout && timeout.timer) {
                clearTimeout(timeout.timer);
                timeout.cancel?.();
            }
            }
        );
        globalObserver.setState({ global_timeouts: [] });
    }
}

export const api_base = new APIBase();
