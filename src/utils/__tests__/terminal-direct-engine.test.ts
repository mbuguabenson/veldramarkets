// @ts-nocheck
const mockMessageListeners = [];
const mockSendPurchase = jest.fn();
const mockObserverEmit = jest.fn();

jest.mock('@/external/bot-skeleton', () => ({
    api_base: {
        account_info: { loginid: 'VRTC123' },
        api: {
            connection: { readyState: 1 },
            send: jest.fn(() => Promise.resolve({ subscription: { id: 'subscription-id' } })),
        },
    },
    observer: { emit: mockObserverEmit },
}));

jest.mock('@/external/bot-skeleton/services/api/connection-bus', () => ({
    onApiMessage: jest.fn(callback => {
        mockMessageListeners.push(callback);
        return { unsubscribe: jest.fn() };
    }),
    onConnectionRestored: jest.fn(() => ({ unsubscribe: jest.fn() })),
    sendPurchase: mockSendPurchase,
}));

jest.mock('@/utils/speed-mode', () => ({ isSpeedModeEnabled: () => true }));

import { TerminalDirectEngine } from '../terminal-direct-engine';

const config = (overrides = {}) => ({
    symbol: 'R_100',
    contractType: 'DIGITEVEN',
    stake: 1,
    currency: 'USD',
    balance: 100,
    duration: 1,
    durationUnit: 't',
    maxStake: 2,
    maxOpenContracts: 2,
    maxMartingaleSteps: 3,
    ...overrides,
});

const mockApi = jest.requireMock('@/external/bot-skeleton').api_base.api;

const flushPromises = async () => {
    await Promise.resolve();
    await Promise.resolve();
};

describe('TerminalDirectEngine safety behavior', () => {
    beforeEach(() => {
        mockMessageListeners.length = 0;
        mockObserverEmit.mockClear();
        mockSendPurchase.mockReset();
        mockApi.send.mockClear();
        mockSendPurchase.mockImplementation(() =>
            Promise.resolve({ buy: { contract_id: `contract-${mockSendPurchase.mock.calls.length}` } })
        );
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('does not resubscribe to a quiet tick feed while the socket is still open', async () => {
        jest.useFakeTimers();
        const engine = new TerminalDirectEngine();

        engine.start(config({ shouldAllowTrade: () => ({ allow: false }) }));
        await flushPromises();
        expect(mockApi.send).toHaveBeenCalledTimes(1);

        jest.advanceTimersByTime(60_000);

        expect(mockApi.send).toHaveBeenCalledTimes(1);
        engine.stop();
    });

    it('caps concurrent Speed Mode contracts and continues tracking them after Stop', async () => {
        const engine = new TerminalDirectEngine();
        const onTradeSettled = jest.fn();
        engine.start(config({ onTradeSettled }));
        await flushPromises();

        const emitTick = (epoch: number) =>
            mockMessageListeners[0]({
                data: { msg_type: 'tick', tick: { symbol: 'R_100', epoch } },
            });
        emitTick(2);
        await flushPromises();
        emitTick(3);
        await flushPromises();

        expect(mockSendPurchase).toHaveBeenCalledTimes(2);
        expect(engine.isRunning()).toBe(true);

        engine.stop();
        expect(engine.hasOpenContract()).toBe(true);
        expect(mockObserverEmit).not.toHaveBeenCalledWith('bot.stop');
        mockMessageListeners[0]({
            data: {
                msg_type: 'proposal_open_contract',
                proposal_open_contract: { contract_id: 'contract-1', is_sold: 1, profit: -1 },
            },
        });
        expect(mockObserverEmit).toHaveBeenCalledWith(
            'bot.contract',
            expect.objectContaining({ accountID: 'VRTC123', contract_id: 'contract-1' })
        );
        expect(mockObserverEmit).not.toHaveBeenCalledWith('bot.stop');
        mockMessageListeners[0]({
            data: {
                msg_type: 'proposal_open_contract',
                proposal_open_contract: { contract_id: 'contract-2', is_sold: 1, profit: -1 },
            },
        });
        expect(engine.hasOpenContract()).toBe(false);
        expect(engine.getStats().totalProfit).toBe(-2);
        expect(onTradeSettled).toHaveBeenCalledTimes(2);
        expect(mockObserverEmit).toHaveBeenLastCalledWith('bot.stop');
    });

    it('does not retry or restart after a purchase result is unknown', async () => {
        const engine = new TerminalDirectEngine();
        const onStatusChange = jest.fn();
        mockSendPurchase.mockRejectedValue({
            name: 'PurchaseUnknown',
            error: { code: 'PurchaseUnknown', message: 'request timed out' },
        });

        engine.start(config({ onStatusChange }));
        await flushPromises();
        mockMessageListeners[0]({
            data: { msg_type: 'tick', tick: { symbol: 'R_100', epoch: 2 } },
        });
        engine.start(config({ onStatusChange }));
        await flushPromises();

        expect(mockSendPurchase).toHaveBeenCalledTimes(1);
        expect(engine.isRunning()).toBe(false);
        expect(onStatusChange).toHaveBeenCalledWith('reconciling');
    });

    it('uses the account balance instead of a fixed Martingale stake or step cap', async () => {
        const engine = new TerminalDirectEngine();
        engine.start(config({ maxStake: undefined, maxMartingaleSteps: undefined, martingale: 2 }));
        await flushPromises();

        const settleLoss = (contractId: string) =>
            mockMessageListeners[0]({
                data: {
                    msg_type: 'proposal_open_contract',
                    proposal_open_contract: { contract_id: contractId, is_sold: 1, profit: -1 },
                },
            });
        const emitTick = (epoch: number) =>
            mockMessageListeners[0]({
                data: { msg_type: 'tick', tick: { symbol: 'R_100', epoch } },
            });

        settleLoss('contract-1');
        emitTick(2);
        await flushPromises();
        expect(mockSendPurchase.mock.calls[1][1].parameters.amount).toBe(2);

        settleLoss('contract-2');
        emitTick(3);
        await flushPromises();
        expect(mockSendPurchase.mock.calls[2][1].parameters.amount).toBe(4);
    });

    it('preserves loss progression when pausing and resuming the same runner', async () => {
        const engine = new TerminalDirectEngine();
        engine.start(config({ martingale: 2 }));
        await flushPromises();

        mockMessageListeners[0]({
            data: {
                msg_type: 'proposal_open_contract',
                proposal_open_contract: { contract_id: 'contract-1', is_sold: 1, profit: -1 },
            },
        });
        expect(engine.getStats().currentStake).toBe(2);

        engine.pause();
        engine.resume();
        await flushPromises();

        expect(mockSendPurchase).toHaveBeenCalledTimes(2);
        expect(mockSendPurchase.mock.calls[1][1].parameters.amount).toBe(2);
    });

    it('caps custom Martingale progression against the latest account balance', async () => {
        const engine = new TerminalDirectEngine();
        engine.start(
            config({
                getAvailableBalance: () => 3,
                maxStake: 100,
                maxMartingaleSteps: undefined,
                martingale: 2,
            })
        );
        await flushPromises();

        const settleLoss = (contractId: string) =>
            mockMessageListeners[0]({
                data: {
                    msg_type: 'proposal_open_contract',
                    proposal_open_contract: { contract_id: contractId, is_sold: 1, profit: -1 },
                },
            });
        const emitTick = (epoch: number) =>
            mockMessageListeners[0]({
                data: { msg_type: 'tick', tick: { symbol: 'R_100', epoch } },
            });

        settleLoss('contract-1');
        emitTick(2);
        await flushPromises();
        expect(mockSendPurchase).toHaveBeenCalledTimes(2);

        settleLoss('contract-2');
        expect(engine.isRunning()).toBe(false);
        expect(mockSendPurchase).toHaveBeenCalledTimes(2);
    });

    it('rejects unsupported both-side contracts instead of coercing them to Even', () => {
        const engine = new TerminalDirectEngine();
        const onLog = jest.fn();

        engine.start(config({ contractType: 'both', onLog }));

        expect(engine.isRunning()).toBe(false);
        expect(mockSendPurchase).not.toHaveBeenCalled();
        expect(onLog).toHaveBeenCalledWith(expect.stringContaining('unsupported'), 'err');
    });
});
