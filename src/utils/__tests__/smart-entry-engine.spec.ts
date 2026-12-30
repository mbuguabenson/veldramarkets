import { createEntryTracker, DEFAULT_SMART_ENTRY, evaluateSmartEntry } from '../smart-entry-engine';

describe('evaluateSmartEntry tick tracking', () => {
    it('counts consecutive same-digit ticks when the live tick buffer is full', () => {
        const digits = [
            ...Array.from({ length: 8 }, (_, digit) => Array(120).fill(digit)).flat(),
            ...Array(35).fill(8),
            ...Array(5).fill(9),
        ];
        digits[digits.length - 1] = 1;

        const config = {
            ...DEFAULT_SMART_ENTRY,
            enabled: true,
            mode: 'differ_auto' as const,
            sampleWindow: 1000,
            differMaxPct: 10,
            differMissTicks: 3,
            differRequireFalling: false,
        };
        const tracker = createEntryTracker();

        let evaluation = evaluateSmartEntry(digits, config, tracker, { tickId: 1 });
        expect(evaluation.ready).toBe(false);

        const nextDigits = [...digits.slice(1), 1];
        evaluation = evaluateSmartEntry(nextDigits, config, tracker, { tickId: 2 });
        expect(evaluation.ready).toBe(false);

        evaluation = evaluateSmartEntry([...nextDigits.slice(1), 1], config, tracker, { tickId: 3 });
        expect(evaluation.ready).toBe(true);
    });
});
