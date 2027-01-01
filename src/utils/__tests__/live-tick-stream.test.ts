const mockConnectionRestoredCallbacks: Array<() => void> = [];

jest.mock('@/external/bot-skeleton', () => ({
    api_base: {
        api: {
            connection: { readyState: 1 },
            send: jest.fn(),
        },
        is_running: false,
        pip_sizes: {},
    },
}));

jest.mock('@/external/bot-skeleton/services/api/connection-bus', () => ({
    onApiMessage: jest.fn(() => ({ unsubscribe: jest.fn() })),
    onConnectionRestored: jest.fn(callback => {
        mockConnectionRestoredCallbacks.push(callback);
        return { unsubscribe: jest.fn() };
    }),
}));

import { liveTickStream } from '../live-tick-stream';

const mockApiBase = jest.requireMock('@/external/bot-skeleton').api_base;

describe('LiveTickStreamManager', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        mockConnectionRestoredCallbacks.length = 0;
        mockApiBase.api.send.mockReset().mockResolvedValue({
            history: { prices: [101, 102] },
            pip_size: 0,
            subscription: { id: 'tick-subscription' },
        });
    });

    afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
    });

    it('does not retry a quiet active stream but restores it after a reconnect', async () => {
        const unsubscribe = liveTickStream.subscribe('R_100', 2, jest.fn());
        await Promise.resolve();
        await Promise.resolve();

        expect(mockApiBase.api.send).toHaveBeenCalledTimes(1);

        jest.advanceTimersByTime(60_000);
        expect(mockApiBase.api.send).toHaveBeenCalledTimes(1);

        mockConnectionRestoredCallbacks[0]();
        await Promise.resolve();
        await Promise.resolve();

        expect(mockApiBase.api.send).toHaveBeenCalledTimes(2);
        unsubscribe();
    });
});
