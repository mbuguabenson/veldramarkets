import {
    getDirectTradeBlockReason,
    getNextMartingaleStake,
    validateTerminalStake,
} from '../terminal-direct-risk';

describe('direct Terminal trade risk limits', () => {
    it('validates stake minimum, currency precision, and available balance', () => {
        expect(validateTerminalStake('0', 'USD', 10)).toMatch(/greater than zero/);
        expect(validateTerminalStake('0.34', 'USD', 10)).toMatch(/at least/);
        expect(validateTerminalStake('1.001', 'USD', 10)).toMatch(/decimal places/);
        expect(validateTerminalStake('2', 'USD', 1)).toMatch(/balance/);
        expect(validateTerminalStake('2', 'USD', 10)).toBeNull();
    });

    it('blocks purchases that exceed the stake or open-contract limit', () => {
        expect(
            getDirectTradeBlockReason({
                stake: 2.01,
                maxStake: 2,
                openContracts: 0,
                maxOpenContracts: 2,
                settledProfit: 0,
                openStake: 0,
            })
        ).toBe('MAX_STAKE');

        expect(
            getDirectTradeBlockReason({
                stake: 1,
                maxStake: 2,
                openContracts: 2,
                maxOpenContracts: 2,
                settledProfit: 0,
                openStake: 0,
            })
        ).toBe('MAX_OPEN_CONTRACTS');
    });

    it('reserves in-flight and open stake against the stop loss', () => {
        expect(
            getDirectTradeBlockReason({
                stake: 1,
                maxStake: 2,
                openContracts: 1,
                maxOpenContracts: 2,
                settledProfit: -1,
                openStake: 1,
                stopLoss: 2,
            })
        ).toBe('STOP_LOSS_RISK');
    });

    it('stops Martingale progression at either configured ceiling', () => {
        expect(getNextMartingaleStake(1, 2, 1, 1, 10, 1)).toEqual({ reason: 'MAX_MARTINGALE_STEPS' });
        expect(getNextMartingaleStake(2, 2, 1, 1, 3, 3)).toEqual({ reason: 'MAX_STAKE' });
        expect(getNextMartingaleStake(1, 2, 1, 0, 4, 3)).toEqual({ stake: 2, steps: 1 });
    });
});
