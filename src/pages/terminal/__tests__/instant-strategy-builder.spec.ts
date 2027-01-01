import { generateInstantStrategyXml } from '../instant-strategy-builder';

const params = {
    market: {
        market: 'synthetic_index',
        submarket: 'random_index',
        symbol: 'R_100',
        display_name: 'Volatility 100 Index',
    },
    tradeTypeCategory: 'digits',
    tradeType: 'evenodd',
    contractType: 'DIGITEVEN',
    prediction: '',
    stake: '1',
    duration: '1',
    durationUnit: 't',
    martingale: '1',
    takeProfit: '',
    stopLoss: '',
    conditions: [],
};

describe('generateInstantStrategyXml', () => {
    it('uses the account currency in generated trade options', () => {
        const xml = generateInstantStrategyXml({ ...params, currency: 'EUR' });

        expect(xml).toContain('<field name="CURRENCY_LIST">EUR</field>');
    });

    it('keeps USD as the fallback currency when none is provided', () => {
        const xml = generateInstantStrategyXml(params);

        expect(xml).toContain('<field name="CURRENCY_LIST">USD</field>');
    });
});
