import { observer } from '@/external/bot-skeleton';

const BRIDGE_KEY = 'dbot_terminal_pending_import';
export const TERMINAL_IMPORT_EVENT = 'terminal.import_from_builder';

export type TTerminalBridgePayload = {
    xml: string;
    name: string;
    ts: number;
};

export const sendBotToTerminal = (xml: string, name: string) => {
    const payload: TTerminalBridgePayload = {
        xml,
        name: name || 'DBot Strategy',
        ts: Date.now(),
    };
    try {
        sessionStorage.setItem(BRIDGE_KEY, JSON.stringify(payload));
    } catch {
        // Ignore storage quota issues; live observer still delivers payload.
    }
    observer.emit(TERMINAL_IMPORT_EVENT, payload);
};

export const consumePendingTerminalImport = (): TTerminalBridgePayload | null => {
    try {
        const raw = sessionStorage.getItem(BRIDGE_KEY);
        if (!raw) return null;
        sessionStorage.removeItem(BRIDGE_KEY);
        const parsed = JSON.parse(raw) as TTerminalBridgePayload;
        if (parsed && typeof parsed.xml === 'string' && parsed.xml.trim().length > 0) {
            return parsed;
        }
    } catch {
        // ignore
    }
    return null;
};
