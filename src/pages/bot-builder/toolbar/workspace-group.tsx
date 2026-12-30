import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { botNotification } from '@/components/bot-notification/bot-notification';
import { BOT_BUILDER_DIGITS_TOGGLE_EVENT } from '@/components/bot-builder-digits-panel';
import { BOT_BUILDER_ENTRY_TOGGLE_EVENT } from '@/components/bot-builder-entry-trigger/bot-builder-entry-trigger';
import { BOT_BUILDER_HOURLY_TARGET_TOGGLE_EVENT } from '@/components/bot-builder-hourly-target/bot-builder-hourly-target';
import { DBOT_TABS } from '@/constants/bot-contents';
import { observer as globalObserver } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { sendBotToTerminal } from '@/utils/terminal-bridge';
import {
    LabelPairedArrowRotateLeftMdRegularIcon,
    LabelPairedArrowRotateRightMdRegularIcon,
    LabelPairedArrowsRotateMdRegularIcon,
    LabelPairedChartLineMdRegularIcon,
    LabelPairedChartTradingviewMdRegularIcon,
    LabelPairedFloppyDiskMdRegularIcon,
    LabelPairedFolderOpenMdRegularIcon,
    LabelPairedMagnifyingGlassMinusMdRegularIcon,
    LabelPairedMagnifyingGlassPlusMdRegularIcon,
    LabelPairedObjectsAlignLeftMdRegularIcon,
    LabelPairedSlidersMdRegularIcon,
    LabelPairedWindowMaximizeMdRegularIcon,
} from '@deriv/quill-icons/LabelPaired';
import { localize } from '@deriv-com/translations';
import { useDevice } from '@deriv-com/ui';
/* [AI] - Analytics event tracking removed - see migrate-docs/MONITORING_PACKAGES.md for re-implementation guide */
/* [/AI] */
import ToolbarIcon from './toolbar-icon';

const WorkspaceGroup = observer(() => {
    const { dashboard, toolbar, load_modal, save_modal } = useStore();
    const { setActiveTab, setPreviewOnPopup, setChartModalVisibility, setTradingViewModalVisibility } = dashboard;
    const { has_redo_stack, has_undo_stack, onResetClick, onSortClick, onUndoClick, onZoomInOutClick } = toolbar;
    const { bot_name, toggleSaveModal } = save_modal;
    const { toggleLoadModal } = load_modal;
    const { isDesktop } = useDevice();

    const handleImportToTerminal = () => {
        const workspace = window.Blockly?.derivWorkspace;
        if (!workspace || !window.Blockly?.Xml) {
            botNotification(localize('Bot Builder workspace is not ready yet.'));
            return;
        }
        try {
            const dom = window.Blockly.Xml.workspaceToDom(workspace);
            const xml = window.Blockly.Xml.domToText(dom);
            sendBotToTerminal(xml, bot_name || 'DBot Strategy');
            setActiveTab(DBOT_TABS.TERMINAL);
            botNotification(localize('Imported bot to Terminal!'));
        } catch {
            botNotification(localize('Failed to export current strategy to Terminal.'));
        }
    };

    return (
        <div className='toolbar__wrapper'>
            <div className='toolbar__group toolbar__group-btn' data-testid='dt_toolbar_group_btn'>
                <ToolbarIcon
                    popover_message={localize('Reset')}
                    icon={
                        <span
                            id='db-toolbar__reset-button'
                            className='toolbar__icon'
                            onClick={onResetClick}
                            data-testid='dt_toolbar_reset_button'
                        >
                            <LabelPairedArrowsRotateMdRegularIcon />
                        </span>
                    }
                />
                <ToolbarIcon
                    popover_message={localize('Import')}
                    icon={
                        <span
                            className='toolbar__icon'
                            id='db-toolbar__import-button'
                            data-testid='dt_toolbar_import_button'
                            onClick={() => {
                                setPreviewOnPopup(true);
                                toggleLoadModal();
                                /* [AI] - Analytics event tracking removed - see migrate-docs/MONITORING_PACKAGES.md for re-implementation guide */
                                /* [/AI] */
                            }}
                        >
                            <LabelPairedFolderOpenMdRegularIcon />
                        </span>
                    }
                />
                <ToolbarIcon
                    popover_message={localize('Save')}
                    icon={
                        <span
                            className='toolbar__icon'
                            id='db-toolbar__save-button'
                            data-testid='dt_toolbar_save_button'
                            onClick={toggleSaveModal}
                        >
                            <LabelPairedFloppyDiskMdRegularIcon />
                        </span>
                    }
                />
                <ToolbarIcon
                    popover_message={localize('Sort blocks')}
                    icon={
                        <span
                            className='toolbar__icon'
                            id='db-toolbar__sort-button'
                            data-testid='dt_toolbar_sort_button'
                            onClick={onSortClick}
                        >
                            <LabelPairedObjectsAlignLeftMdRegularIcon />
                        </span>
                    }
                />
                {isDesktop && (
                    <>
                        <div className='vertical-divider' />
                        <ToolbarIcon
                            popover_message={localize('Charts')}
                            icon={
                                <span
                                    className='toolbar__icon'
                                    id='db-toolbar__charts-button'
                                    onClick={() => setChartModalVisibility()}
                                >
                                    <LabelPairedChartLineMdRegularIcon />
                                </span>
                            }
                        />
                        <ToolbarIcon
                            popover_message={localize('TradingView Chart')}
                            icon={
                                <span
                                    className='toolbar__icon'
                                    id='db-toolbar__tradingview-button'
                                    onClick={() => setTradingViewModalVisibility()}
                                >
                                    <LabelPairedChartTradingviewMdRegularIcon />
                                </span>
                            }
                        />
                    </>
                )}
                <div className='vertical-divider' />
                <ToolbarIcon
                    popover_message={localize('Undo')}
                    icon={
                        <span
                            className={classNames('toolbar__icon undo', {
                                'toolbar__icon--disabled': !has_undo_stack,
                            })}
                            id='db-toolbar__undo-button'
                            data-testid='dt_toolbar_undo_button'
                            onClick={() => onUndoClick(/* redo */ false)}
                        >
                            <LabelPairedArrowRotateLeftMdRegularIcon />
                        </span>
                    }
                />
                <ToolbarIcon
                    popover_message={localize('Redo')}
                    icon={
                        <span
                            className={classNames('toolbar__icon redo', {
                                'toolbar__icon--disabled': !has_redo_stack,
                            })}
                            id='db-toolbar__redo-button'
                            data-testid='dt_toolbar_redo_button'
                            onClick={() => onUndoClick(/* redo */ true)}
                        >
                            <LabelPairedArrowRotateRightMdRegularIcon />
                        </span>
                    }
                />
                <div className='vertical-divider' />
                <ToolbarIcon
                    popover_message={localize('Hourly Target')}
                    icon={
                        <span
                            id='db-toolbar__hourly-target-button'
                            className='toolbar__icon'
                            onClick={() => globalObserver.emit(BOT_BUILDER_HOURLY_TARGET_TOGGLE_EVENT)}
                            data-testid='dt_toolbar_hourly_target_button'
                        >
                            <svg
                                viewBox='0 0 24 24'
                                width='18'
                                height='18'
                                fill='none'
                                stroke='currentColor'
                                strokeWidth='2.1'
                                strokeLinecap='round'
                                strokeLinejoin='round'
                                aria-hidden='true'
                            >
                                <circle cx='12' cy='12' r='9' />
                                <polyline points='12 7 12 12 15.5 14' />
                            </svg>
                        </span>
                    }
                />
                <ToolbarIcon
                    popover_message={localize('Digits Distribution (%)')}
                    icon={
                        <span
                            id='db-toolbar__digits-dist-button'
                            className='toolbar__icon'
                            onClick={() => globalObserver.emit(BOT_BUILDER_DIGITS_TOGGLE_EVENT)}
                            data-testid='dt_toolbar_digits_dist_button'
                        >
                            <svg
                                viewBox='0 0 24 24'
                                width='18'
                                height='18'
                                fill='none'
                                stroke='currentColor'
                                strokeWidth='2.1'
                                strokeLinecap='round'
                                strokeLinejoin='round'
                                aria-hidden='true'
                            >
                                <rect x='3' y='12' width='4' height='8' rx='1' />
                                <rect x='10' y='6' width='4' height='14' rx='1' />
                                <rect x='17' y='9' width='4' height='11' rx='1' />
                            </svg>
                        </span>
                    }
                />
                <ToolbarIcon
                    popover_message={localize('Smart Entry Trigger (Optional)')}
                    icon={
                        <span
                            id='db-toolbar__entry-trigger-button'
                            className='toolbar__icon'
                            onClick={() => globalObserver.emit(BOT_BUILDER_ENTRY_TOGGLE_EVENT)}
                            data-testid='dt_toolbar_entry_trigger_button'
                        >
                            <LabelPairedSlidersMdRegularIcon />
                        </span>
                    }
                />
                <ToolbarIcon
                    popover_message={localize('Import this bot to Terminal')}
                    icon={
                        <button
                            type='button'
                            className='toolbar__terminal-btn'
                            id='db-toolbar__import-terminal-button'
                            data-testid='dt_toolbar_import_terminal_button'
                            onClick={handleImportToTerminal}
                        >
                            <LabelPairedWindowMaximizeMdRegularIcon />
                            <span className='toolbar__terminal-btn-label'>{localize('Import to Terminal')}</span>
                        </button>
                    }
                />
            </div>
        </div>
    );
});

export default WorkspaceGroup;
