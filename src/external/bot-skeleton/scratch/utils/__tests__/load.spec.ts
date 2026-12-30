import { load } from '../index';
import DBotStore from '../../dbot-store';

jest.mock('../../backward-compatibility', () =>
    jest.fn().mockImplementation(() => ({
        convertStrategy: () => {
            throw new Error('conversion failed');
        },
    }))
);

describe('load', () => {
    const setLoading = jest.fn();
    const setOpenButtonDisabled = jest.fn();
    const setLoadedLocalFile = jest.fn();

    beforeEach(() => {
        jest.clearAllMocks();
        DBotStore.setInstance({
            client: { loginid: '' },
            load_modal: { setOpenButtonDisabled, setLoadedLocalFile },
            setLoading,
        } as never);
        window.Blockly = {
            utils: {
                xml: {
                    textToDom: () => ({}),
                },
            },
        } as never;
    });

    afterEach(() => {
        window.Blockly = undefined;
    });

    it('clears loading state when strategy conversion throws', async () => {
        await expect(
            load({
                block_string: '<xml><block type="test" /></xml>',
                drop_event: null,
                file_name: 'test',
                strategy_id: null,
                from: 'local',
                workspace: {},
                showIncompatibleStrategyDialog: false,
                show_snackbar: false,
            })
        ).rejects.toThrow('conversion failed');

        expect(setLoading).toHaveBeenNthCalledWith(1, true);
        expect(setLoading).toHaveBeenLastCalledWith(false);
        expect(setOpenButtonDisabled).toHaveBeenCalledWith(false);
    });
});
