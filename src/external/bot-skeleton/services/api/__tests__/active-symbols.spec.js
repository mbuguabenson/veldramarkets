jest.mock('../api-base', () => ({
    api_base: {
        has_active_symbols: false,
        active_symbols: [],
        active_symbols_promise: null,
        getActiveSymbols: jest.fn(),
    },
}));

jest.mock('../../../../../services/active-symbol-categorization.service', () => ({
    activeSymbolCategorizationService: {
        processActiveSymbols: jest.fn(() => ({})),
    },
}));

import ActiveSymbols from '../active-symbols';
import { api_base } from '../api-base';

describe('ActiveSymbols', () => {
    beforeEach(() => {
        api_base.has_active_symbols = false;
        api_base.active_symbols = [];
        api_base.active_symbols_promise = null;
        api_base.getActiveSymbols.mockReset();
    });

    it('shares an active-symbol retrieval across concurrent callers', async () => {
        const symbols = [{ symbol: 'R_50', underlying_symbol: 'R_50' }];
        api_base.getActiveSymbols.mockResolvedValueOnce([]).mockResolvedValue(symbols);
        const activeSymbols = new ActiveSymbols({ initialise: jest.fn().mockResolvedValue() });
        const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});

        const results = await Promise.all([
            activeSymbols.retrieveActiveSymbols(),
            activeSymbols.retrieveActiveSymbols(),
        ]);

        expect(api_base.getActiveSymbols).toHaveBeenCalledTimes(2);
        expect(warning).toHaveBeenCalledTimes(1);
        expect(results).toEqual([symbols, symbols]);
        warning.mockRestore();
    });
});
