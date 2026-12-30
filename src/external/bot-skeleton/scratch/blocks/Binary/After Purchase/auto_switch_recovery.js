import { localize } from '@deriv-com/translations';
import { modifyContextMenu } from '../../../utils';

const RECOVERY_MARKETS = [
    ['Keep Current', 'KEEP'],
    ['Volatility 10 Index', 'R_10'],
    ['Volatility 25 Index', 'R_25'],
    ['Volatility 50 Index', 'R_50'],
    ['Volatility 75 Index', 'R_75'],
    ['Volatility 100 Index', 'R_100'],
    ['Volatility 10 (1s) Index', '1HZ10V'],
    ['Volatility 25 (1s) Index', '1HZ25V'],
    ['Volatility 50 (1s) Index', '1HZ50V'],
    ['Volatility 75 (1s) Index', '1HZ75V'],
    ['Volatility 100 (1s) Index', '1HZ100V'],
];

const RECOVERY_TRADE_TYPES = [
    ['Keep Current', 'KEEP'],
    ['Over (DIGITOVER)', 'DIGITOVER'],
    ['Under (DIGITUNDER)', 'DIGITUNDER'],
    ['Even (DIGITEVEN)', 'DIGITEVEN'],
    ['Odd (DIGITODD)', 'DIGITODD'],
    ['Differs (DIGITDIFF)', 'DIGITDIFF'],
    ['Matches (DIGITMATCH)', 'DIGITMATCH'],
    ['Rise (CALL)', 'CALL'],
    ['Fall (PUT)', 'PUT'],
];

const TRIGGER_OPTIONS = [
    ['On loss', 'on_loss'],
    ['After 2 losses', 'after_2_losses'],
    ['After 3 losses', 'after_3_losses'],
    ['Every trade', 'every_trade'],
];

window.Blockly.Blocks.auto_switch_recovery = {
    init() {
        this.jsonInit(this.definition());
    },
    definition() {
        return {
            message0: localize(
                'Auto-Switch Recovery %1 Active · Trigger %2 · Market %3 · Trade %4 · Prediction %5'
            ),
            args0: [
                {
                    type: 'field_checkbox',
                    name: 'ENABLED',
                    checked: false,
                },
                {
                    type: 'field_dropdown',
                    name: 'TRIGGER_ON',
                    options: TRIGGER_OPTIONS,
                },
                {
                    type: 'field_dropdown',
                    name: 'TARGET_SYMBOL',
                    options: RECOVERY_MARKETS,
                },
                {
                    type: 'field_dropdown',
                    name: 'TARGET_CONTRACT_TYPE',
                    options: RECOVERY_TRADE_TYPES,
                },
                {
                    type: 'field_number',
                    name: 'TARGET_PREDICTION',
                    value: 4,
                    min: 0,
                    max: 9,
                    precision: 1,
                },
            ],
            colour: window.Blockly.Colours.Special1.colour,
            colourSecondary: window.Blockly.Colours.Special1.colourSecondary,
            colourTertiary: window.Blockly.Colours.Special1.colourTertiary,
            previousStatement: null,
            nextStatement: null,
            tooltip: localize(
                'Only when Active is checked: automatically switches market/volatility, trade type (e.g. recover Differs with Over/Under), and prediction for the next trade.'
            ),
            category: window.Blockly.Categories.After_Purchase,
        };
    },
    meta() {
        return {
            display_name: localize('Auto-Switch Recovery (Market / Trade Type)'),
            description: localize(
                'When activated, switches market, volatility, trade type, and prediction on loss or every trade (for example, recovering a Differs loss using Over/Under).'
            ),
            key_words: localize('auto switch market volatility trade type recover differ over under'),
        };
    },
    customContextMenu(menu) {
        modifyContextMenu(menu);
    },
    restricted_parents: ['after_purchase'],
};

window.Blockly.JavaScript.javascriptGenerator.forBlock.auto_switch_recovery = block => {
    const enabled = block.getFieldValue('ENABLED') === 'TRUE';
    const triggerOn = block.getFieldValue('TRIGGER_ON') || 'on_loss';
    const symbol = block.getFieldValue('TARGET_SYMBOL') || 'KEEP';
    const contractType = block.getFieldValue('TARGET_CONTRACT_TYPE') || 'KEEP';
    const prediction = Number(block.getFieldValue('TARGET_PREDICTION') ?? 4);

    if (!enabled) {
        return '// Auto-Switch Recovery disabled\n';
    }

    return `Bot.applyRecoverySwitch(${JSON.stringify({
        enabled,
        triggerOn,
        symbol,
        contractType,
        prediction: Number.isFinite(prediction) ? Math.max(0, Math.min(9, Math.floor(prediction))) : 4,
    })});\n`;
};
