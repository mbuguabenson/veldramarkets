import BlockConversion from '../backward-compatibility';

describe('BlockConversion variable fields', () => {
    afterEach(() => {
        window.Blockly = undefined;
    });

    it('reads variable names from XML text content', () => {
        class FieldVariable {
            setValue = jest.fn();
        }

        const variableField = new FieldVariable();
        const block = {
            setCollapsed: jest.fn(),
            setMovable: jest.fn(),
            setDeletable: jest.fn(),
            setDisabled: jest.fn(),
            getField: jest.fn(() => variableField),
        };
        const workspace = {
            newBlock: jest.fn(() => block),
        };
        const getOrCreateVariablePackage = jest.fn(() => ({ id_: 'stake-id' }));

        window.Blockly = {
            Options: class {},
            createVirtualWorkspace_: () => workspace,
            Blocks: { test_block: {} },
            FieldVariable,
            Variables: { getOrCreateVariablePackage },
        } as never;

        const converter = new BlockConversion();
        const document = new DOMParser().parseFromString(
            '<block type="test_block"><field name="VAR" id="stake-id">Initial Stake</field></block>',
            'text/xml'
        );

        expect(() => converter.convertBlockNode(document.documentElement)).not.toThrow();
        expect(getOrCreateVariablePackage).toHaveBeenCalledWith(workspace, 'stake-id', 'Initial Stake', '');
        expect(variableField.setValue).toHaveBeenCalledWith('stake-id');
    });
});
