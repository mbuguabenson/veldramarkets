import React from 'react';
import { observer as globalObserver } from '@/external/bot-skeleton/utils/observer';

const SPEED_MODE_STORAGE_KEY = 'veldra_speed_mode_v1';
export const SPEED_MODE_CHANGED_EVENT = 'veldra.speed_mode.changed';

let cachedSpeedMode: boolean | null = null;

export const isSpeedModeEnabled = (): boolean => {
    if (cachedSpeedMode !== null) return cachedSpeedMode;
    try {
        cachedSpeedMode = localStorage.getItem(SPEED_MODE_STORAGE_KEY) === '1';
    } catch {
        cachedSpeedMode = false;
    }
    return cachedSpeedMode;
};

export const setSpeedModeEnabled = (enabled: boolean) => {
    const next = Boolean(enabled);
    cachedSpeedMode = next;
    try {
        localStorage.setItem(SPEED_MODE_STORAGE_KEY, next ? '1' : '0');
    } catch {
        // ignore storage errors
    }
    globalObserver.emit(SPEED_MODE_CHANGED_EVENT, next);
};

export const toggleSpeedMode = (): boolean => {
    const next = !isSpeedModeEnabled();
    setSpeedModeEnabled(next);
    return next;
};

export const useSpeedMode = (): [boolean, (next: boolean) => void] => {
    const [enabled, setEnabled] = React.useState<boolean>(() => isSpeedModeEnabled());

    React.useEffect(() => {
        const handler = (val: boolean) => setEnabled(Boolean(val));
        globalObserver.register(SPEED_MODE_CHANGED_EVENT, handler);
        return () => globalObserver.unregister(SPEED_MODE_CHANGED_EVENT, handler);
    }, []);

    const update = React.useCallback((next: boolean) => {
        setSpeedModeEnabled(next);
    }, []);

    return [enabled, update];
};
