import { sendPurchase } from '../connection-bus';

describe('sendPurchase', () => {
    it('marks a request unknown if the connection closes while awaiting the result', async () => {
        const socket = new EventTarget();
        socket.readyState = 1;
        const api = {
            connection: socket,
            send: jest.fn(() => new Promise(() => {})),
        };
        const pending = sendPurchase(api, { buy: '1' }, 'Check open contracts', 1000);

        socket.dispatchEvent(new Event('close'));

        await expect(pending).rejects.toMatchObject({
            name: 'PurchaseUnknown',
            error: { code: 'PurchaseUnknown' },
        });
        expect(api.send).toHaveBeenCalledTimes(1);
    });

    it('marks a request unknown when the result times out', async () => {
        const socket = new EventTarget();
        socket.readyState = 1;
        const api = {
            connection: socket,
            send: jest.fn(() => new Promise(() => {})),
        };

        await expect(sendPurchase(api, { buy: '1' }, 'Check open contracts', 1)).rejects.toMatchObject({
            name: 'PurchaseUnknown',
            error: { code: 'PurchaseUnknown' },
        });
        expect(api.send).toHaveBeenCalledTimes(1);
    });

    it('reports a known disconnect when the request was never sent', async () => {
        const api = { connection: { readyState: 3 }, send: jest.fn() };

        await expect(sendPurchase(api, { buy: '1' }, 'Check open contracts')).rejects.toMatchObject({
            name: 'DisconnectError',
            error: { code: 'DisconnectError' },
        });
        expect(api.send).not.toHaveBeenCalled();
    });
});
