import { applyBotConfigToXml, isPositiveStake } from '../bot-config-xml';

const makeStrategyXml = () =>
    '<xml><block type="trade_definition_tradeoptions"><value name="AMOUNT"><shadow type="math_number_positive"><field name="NUM">1.25</field></shadow></value></block></xml>';

const readStake = (xml: string) => {
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    return doc.querySelector('value[name="AMOUNT"] field[name="NUM"]')?.textContent;
};

describe('applyBotConfigToXml stake overrides', () => {
    it('does not replace the source amount with zero', () => {
        const updated = applyBotConfigToXml(makeStrategyXml(), { stake: '0' });

        expect(readStake(updated)).toBe('1.25');
    });

    it('applies a positive stake override', () => {
        const updated = applyBotConfigToXml(makeStrategyXml(), { stake: '2.5' });

        expect(readStake(updated)).toBe('2.5');
    });
});

describe('isPositiveStake', () => {
    it('rejects missing and invalid stake values', () => {
        expect(isPositiveStake(undefined)).toBe(false);
        expect(isPositiveStake(null)).toBe(false);
        expect(isPositiveStake('')).toBe(false);
        expect(isPositiveStake('0')).toBe(false);
        expect(isPositiveStake('NaN')).toBe(false);
    });

    it('accepts a positive numeric value', () => {
        expect(isPositiveStake('0.8')).toBe(true);
    });
});
