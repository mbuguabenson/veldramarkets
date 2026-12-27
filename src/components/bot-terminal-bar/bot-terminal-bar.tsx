import React from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { botNotification } from '@/components/bot-notification/bot-notification';
import { save_types } from '@/external/bot-skeleton/constants';
import { CONNECTION_STATUS, connectionStatus$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { load } from '@/external/bot-skeleton/scratch/utils';
import { useStore } from '@/hooks/useStore';
import useNavigatorOnline from '@/hooks/useNavigatorOnline';
import { localize } from '@deriv-com/translations';
import './bot-terminal-bar.scss';

const MAX_FILE_BYTES = 2 * 1024 * 1024;

const BotTerminalBar = observer(() => {
    const { run_panel, blockly_store } = useStore();
    const is_busy = run_panel.is_running || run_panel.has_open_contract || blockly_store.is_loading;
    const is_online = useNavigatorOnline();
    const [status, setStatus] = React.useState(connectionStatus$.getValue());
    const [bot_name, setBotName] = React.useState('');
    const [is_dragging, setIsDragging] = React.useState(false);
    const input_ref = React.useRef<HTMLInputElement>(null);

    React.useEffect(() => {
        const subscription = connectionStatus$.subscribe(setStatus);
        return () => subscription.unsubscribe();
    }, []);

    let state = 'connecting';
    let label = localize('Connecting...');
    if (!is_online) {
        state = 'offline';
        label = localize('No internet');
    } else if (status === CONNECTION_STATUS.OPENED) {
        state = 'live';
        label = localize('Connected');
    }

    const uploadBot = async (file?: File) => {
        if (!file || is_busy) return;
        if (!/\.xml$/i.test(file.name) || file.size > MAX_FILE_BYTES) {
            botNotification(localize('Choose a bot file in .xml format, up to 2 MB.'));
            return;
        }
        const file_name = file.name.replace(/\.xml$/i, '');
        const result = await load({
            block_string: await file.text(),
            file_name,
            workspace: window.Blockly?.derivWorkspace,
            from: save_types.LOCAL,
            drop_event: null,
            strategy_id: null,
            showIncompatibleStrategyDialog: false,
        });
        if (!result?.error) setBotName(file_name);
    };

    return (
        <div
            className={classNames('bot-terminal-bar', { 'bot-terminal-bar--dragging': is_dragging })}
            onDragOver={e => {
                e.preventDefault();
                setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={e => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragging(false);
                uploadBot(e.dataTransfer.files[0]);
            }}
        >
            <span className={`bot-terminal-bar__status bot-terminal-bar__status--${state}`} role='status'>
                {label}
            </span>
            <button
                type='button'
                className='bot-terminal-bar__upload'
                disabled={is_busy}
                onClick={() => input_ref.current?.click()}
            >
                {localize('Upload bot')}
            </button>
            <span className='bot-terminal-bar__name'>{bot_name || localize('or drop an .xml file here')}</span>
            <input
                ref={input_ref}
                type='file'
                accept='.xml,application/xml,text/xml'
                hidden
                onChange={e => {
                    uploadBot(e.target.files?.[0]);
                    e.target.value = '';
                }}
            />
        </div>
    );
});

export default BotTerminalBar;
