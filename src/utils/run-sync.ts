import { observer as globalObserver } from '@/external/bot-skeleton';

export const RUN_SYNC_EVENTS = {
    STOP_ALL: 'veldra.run_sync.stop_all',
    STATUS_CHANGED: 'veldra.run_sync.status',
};

export type TRunSyncSource = 'global' | 'terminal' | 'strategy_builder' | 'bot_builder';

export type TRunSyncStatus = {
    active: boolean;
    source: TRunSyncSource | null;
    label: string;
};

type TTabRunner = {
    run: () => Promise<void> | void;
    stop: () => void;
    isActive: () => boolean;
};

const tabRunners = new Map<number, TTabRunner>();
let currentStatus: TRunSyncStatus = { active: false, source: null, label: '' };

export const registerTabRunner = (tabIndex: number, runner: TTabRunner) => {
    tabRunners.set(tabIndex, runner);
    return () => {
        if (tabRunners.get(tabIndex) === runner) {
            tabRunners.delete(tabIndex);
        }
    };
};

export const getTabRunner = (tabIndex: number): TTabRunner | undefined => tabRunners.get(tabIndex);

export const getRunSyncStatus = (): TRunSyncStatus => currentStatus;

export const setRunSyncStatus = (status: TRunSyncStatus) => {
    currentStatus = status;
    globalObserver.emit(RUN_SYNC_EVENTS.STATUS_CHANGED, status);
};

export const broadcastStopAll = (reason = 'Stopped by user.') => {
    currentStatus = { active: false, source: null, label: '' };
    globalObserver.emit(RUN_SYNC_EVENTS.STOP_ALL, reason);
    globalObserver.emit(RUN_SYNC_EVENTS.STATUS_CHANGED, currentStatus);
};
