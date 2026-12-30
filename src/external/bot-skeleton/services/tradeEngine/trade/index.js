import { onApiMessage } from '../../api/connection-bus';
import { applyMiddleware, createStore } from 'redux';
import { thunk } from 'redux-thunk';
import { getLocalizedErrorMessage } from '@/constants/backend-error-messages';
import { isSpeedModeEnabled } from '@/utils/speed-mode';
import { createError } from '../../../utils/error';
import { observer as globalObserver } from '../../../utils/observer';
import { api_base } from '../../api/api-base';
import { checkBlocksForProposalRequest, doUntilDone } from '../utils/helpers';
import { expectInitArg } from '../utils/sanitize';
import { proposalsReady, start } from './state/actions';
import * as constants from './state/constants';
import rootReducer from './state/reducers';
import Balance from './Balance';
import OpenContract from './OpenContract';
import Proposal from './Proposal';
import Purchase from './Purchase';
import Sell from './Sell';
import Ticks from './Ticks';
import Total from './Total';

const watchBefore = (store, engine) =>
    watchScope({
        store,
        engine,
        stopScope: constants.DURING_PURCHASE,
        passScope: constants.BEFORE_PURCHASE,
        passFlag: 'proposalsReady',
        allowImmediateReady: true,
    });

const watchDuring = (store, engine) =>
    watchScope({
        store,
        engine,
        stopScope: constants.STOP,
        passScope: constants.DURING_PURCHASE,
        passFlag: 'openContract',
        allowImmediateReady: false,
    });

const watchScope = ({ store, engine, stopScope, passScope, passFlag, allowImmediateReady }) => {
    const initial = store.getState();
    // in case watch is called after stop is fired
    if (initial.scope === stopScope || engine?.$scope?.stopped) {
        return Promise.resolve(false);
    }

    // Resolve immediately AT MOST ONCE per tick epoch when BEFORE_PURCHASE & proposals are already ready.
    // This eliminates the multi-tick startup delay WITHOUT causing a tight microtask loop
    // inside `while (watch('before')) { ... }` when the strategy doesn't purchase on that tick.
    const speedMode = isSpeedModeEnabled();
    const alreadyBoughtThisTick =
        speedMode &&
        initial.newTick !== undefined &&
        engine?.lastPurchasedEpoch === initial.newTick &&
        engine?.lastPurchasedSymbol === engine?.symbol;
    const alreadyEvaluatedThisTick =
        initial.newTick !== undefined && engine?.lastWatchBeforeEpoch === initial.newTick;

    if (
        allowImmediateReady &&
        !engine?.isPaused &&
        initial.scope === passScope &&
        initial[passFlag] &&
        initial.newTick !== undefined &&
        !alreadyBoughtThisTick &&
        !alreadyEvaluatedThisTick
    ) {
        if (engine) engine.lastWatchBeforeEpoch = initial.newTick;
        return Promise.resolve(true);
    }

    let lastSeenTick = initial.newTick;
    return new Promise(resolve => {
        const unsubscribe = store.subscribe(() => {
            const newState = store.getState();

            if (newState.scope === stopScope || engine?.$scope?.stopped) {
                unsubscribe();
                resolve(false);
                return;
            }

            if (engine?.isPaused) return;

            const isNewTick = newState.newTick !== undefined && newState.newTick !== lastSeenTick;
            if (!isNewTick) return;
            lastSeenTick = newState.newTick;

            const duplicateSameTick =
                allowImmediateReady &&
                newState.newTick !== undefined &&
                engine?.lastPurchasedEpoch === newState.newTick &&
                engine?.lastPurchasedSymbol === engine?.symbol;

            if (newState.scope === passScope && newState[passFlag] && !duplicateSameTick) {
                if (allowImmediateReady && engine) {
                    engine.lastWatchBeforeEpoch = newState.newTick;
                }
                unsubscribe();
                resolve(true);
            }
        });
    });
};

export default class TradeEngine extends Balance(Purchase(Sell(OpenContract(Proposal(Ticks(Total(class {}))))))) {
    constructor($scope) {
        super();
        this.observer = $scope.observer;
        this.$scope = $scope;
        this.observe();
        this.data = {
            contract: {},
            proposals: [],
        };
        this.subscription_id_for_accumulators = null;
        this.is_proposal_requested_for_accumulators = false;
        this.isPaused = false;
        this.lastPurchasedEpoch = null;
        this.lastPurchasedSymbol = null;
        this.lastWatchBeforeEpoch = null;
        this.activeRecoveryContractType = null;
        this.recoveryLossStreak = 0;
        this.store = createStore(rootReducer, applyMiddleware(thunk));
    }

    init(...args) {
        const [token, options] = expectInitArg(args);
        const { symbol } = options;

        this.initArgs = args;
        this.options = options;
        this.startPromise = this.loginAndGetBalance(token);

        if (!this.checkTicksPromiseExists() || this.symbol !== symbol) this.watchTicks(symbol);
    }

    start(tradeOptions) {
        if (!this.options) {
            throw createError('NotInitialized', getLocalizedErrorMessage('NotInitialized'));
        }

        globalObserver.emit('bot.running');

        const validated_trade_options = this.validateTradeOptions(tradeOptions);

        this.tradeOptions = { ...validated_trade_options, symbol: this.options.symbol };
        this.store.dispatch(start());
        this.checkLimits(validated_trade_options);

        this.makeDirectPurchaseDecision();
    }

    loginAndGetBalance(token) {
        if (this.token === token) {
            return Promise.resolve();
        }
        // for strategies using total runs, GetTotalRuns function is trying to get loginid and it gets called before Proposals calls.
        // the below required loginid to be set in Proposal calls where loginAndGetBalance gets resolved.
        // Earlier this used to happen as soon as we get ticks_history response and by the time GetTotalRuns gets called we have required info.
        this.accountInfo = api_base.account_info;
        this.token = api_base.token;
        return new Promise(resolve => {
            // Try to recover from a situation where API doesn't give us a correct response on
            // "proposal_open_contract" which would make the bot run forever. When there's a "sell"
            // event, wait a couple seconds for the API to give us the correct "proposal_open_contract"
            // response, if there's none after x seconds. Send an explicit request, which _should_
            // solve the issue. This is a backup!
            const subscription = onApiMessage(({ data }) => {
                if (data.msg_type === 'transaction' && data.transaction.action === 'sell') {
                    this.transaction_recovery_timeout = setTimeout(() => {
                        const { contract } = this.data;
                        const is_same_contract = contract.contract_id === data.transaction.contract_id;
                        const is_open_contract = contract.status === 'open';
                        if (is_same_contract && is_open_contract) {
                            doUntilDone(() => {
                                api_base.api.send({ proposal_open_contract: 1, contract_id: contract.contract_id });
                            }, ['PriceMoved']);
                        }
                    }, 1500);
                }
                resolve();
            });
            api_base.pushSubscription(subscription);
        });
    }

    observe() {
        this.observeOpenContract();
        this.observeBalance();
        this.observeProposals();
    }

    watch(watchName) {
        if (watchName === 'before') {
            return watchBefore(this.store, this);
        }
        return watchDuring(this.store, this);
    }

    /**
     * Triggered by the custom Blockly `auto_switch_recovery` block.
     * Switches market/volatility, trade type, and prediction ONLY when activated.
     */
    applyRecoverySwitch(cfg = {}) {
        if (!cfg || !cfg.enabled) return;
        const lastProfit = Number(this.data?.contract?.profit ?? 0);
        const lastWon = lastProfit > 0;
        this.recoveryLossStreak = lastWon ? 0 : (this.recoveryLossStreak || 0) + 1;

        const trigger = cfg.triggerOn || 'on_loss';
        const shouldSwitch =
            trigger === 'every_trade' ||
            (trigger === 'on_loss' && !lastWon) ||
            (trigger === 'after_2_losses' && !lastWon && this.recoveryLossStreak >= 2) ||
            (trigger === 'after_3_losses' && !lastWon && this.recoveryLossStreak >= 3);

        if (!shouldSwitch) return;

        if (trigger === 'after_2_losses' || trigger === 'after_3_losses') {
            this.recoveryLossStreak = 0;
        }

        if (cfg.symbol && cfg.symbol !== 'KEEP' && cfg.symbol !== this.symbol) {
            if (this.options) this.options.symbol = cfg.symbol;
            if (this.tradeOptions) this.tradeOptions.symbol = cfg.symbol;
            this.watchTicks(cfg.symbol);
        }
        if (cfg.contractType && cfg.contractType !== 'KEEP') {
            this.activeRecoveryContractType = cfg.contractType;
        }
        if (
            cfg.contractType &&
            ['DIGITOVER', 'DIGITUNDER', 'DIGITDIFF', 'DIGITMATCH'].includes(cfg.contractType) &&
            Number.isFinite(Number(cfg.prediction))
        ) {
            if (this.tradeOptions) {
                this.tradeOptions.prediction = Math.max(0, Math.min(9, Math.floor(Number(cfg.prediction))));
            }
        }
        globalObserver.emit('ui.log.info', {
            message: `Auto-Switch Recovery applied: ${cfg.symbol !== 'KEEP' ? cfg.symbol : this.symbol} · ${
                cfg.contractType !== 'KEEP' ? cfg.contractType : 'same trade'
            }${Number.isFinite(Number(cfg.prediction)) ? ` #${cfg.prediction}` : ''}`,
        });
    }

    makeDirectPurchaseDecision() {
        const { has_payout_block, is_basis_payout } = checkBlocksForProposalRequest();
        this.is_proposal_subscription_required = has_payout_block || is_basis_payout;

        if (this.is_proposal_subscription_required) {
            this.makeProposals({ ...this.options, ...this.tradeOptions });
            this.checkProposalReady();
        } else {
            this.store.dispatch(proposalsReady());
        }
    }
}
