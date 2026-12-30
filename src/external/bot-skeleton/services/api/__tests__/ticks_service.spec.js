jest.mock('../api-base', () => ({
    api_base: {
        api: { send: jest.fn() },
        is_running: true,
        pip_sizes: {},
        pushSubscription: jest.fn(),
    },
}));
jest.mock('../connection-bus', () => ({
    onApiMessage: jest.fn(() => ({ unsubscribe: jest.fn() })),
    onConnectionRestored: jest.fn(() => ({ unsubscribe: jest.fn() })),
}));
jest.mock('../../tradeEngine/utils/helpers', () => ({
    doUntilDone: jest.fn(request => request()),
    getUUID: () => 'tick-listener-id',
}));
jest.mock('../../../utils/binary-utils', () => ({
    getLast: values => values[values.length - 1],
    historyToTicks: jest.fn(history => history.ticks),
}));
jest.mock('../../../utils/observer', () => ({ observer: { emit: jest.fn() } }));

import TicksService from '../ticks_service';

const { api_base: mockApiBase } = jest.requireMock('../api-base');
const { doUntilDone: mockDoUntilDone } = jest.requireMock('../../tradeEngine/utils/helpers');
const { historyToTicks: mockHistoryToTicks } = jest.requireMock('../../../utils/binary-utils');
const mockApi = mockApiBase.api;

describe('TicksService', () => {
    beforeEach(() => {
        mockApi.send.mockReset();
        mockDoUntilDone.mockClear();
        mockHistoryToTicks.mockClear();
        mockApiBase.pushSubscription.mockClear();
    });

    it('does not retry AlreadySubscribed and hydrates history without another subscription', async () => {
        const history = { ticks: [{ epoch: 1, quote: 101 }] };
        mockApi.send
            .mockRejectedValueOnce({ error: { code: 'AlreadySubscribed' } })
            .mockResolvedValueOnce({ history });
        const service = new TicksService();

        const ticks = await service.requestTicks({ symbol: 'R_100', style: 'ticks' });

        expect(mockDoUntilDone).toHaveBeenCalledWith(expect.any(Function), [], mockApiBase);
        expect(mockApi.send).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({ ticks_history: 'R_100', subscribe: 1 })
        );
        expect(mockApi.send).toHaveBeenNthCalledWith(
            2,
            expect.not.objectContaining({ subscribe: expect.anything() })
        );
        expect(ticks).toEqual(history.ticks);
        expect(service.ticks.get('R_100')).toEqual(history.ticks);
    });
});
