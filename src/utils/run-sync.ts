import { observer as globalObserver } from '@/external/bot-skeleton';

export const RUN_SYNC_EVENTS = {
    STOP_ALL: 'veldra.run_sync.stop_all',
    PAUSE_ALL: 'veldra.run_sync.pause_all',
    RESUME_ALL: 'veldra.run_sync.resume_all',
    STATUS_CHANGED: 'veldra.run_sync.status',
};

export type TRunSyncSource = 'global' | 'terminal' | 'strategy_builder' | 'bot_builder';

export type TRunSyncStatus = {
    active: boolean;
    isPaused?: boolean;
    source: TRunSyncSource | null;
    label: string;
};

type TTabRunner = {
    run: () => Promise<void> | void;
    stop: () => void;
    pause?: () => void;
    resume?: () => void;
    isActive: () => boolean;
};

const tabRunners = new Map<number, TTabRunner>();
let currentStatus: TRunSyncStatus = { active: false, isPaused: false, source: null, label: '' };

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
    currentStatus = { isPaused: false, ...status };
    globalObserver.emit(RUN_SYNC_EVENTS.STATUS_CHANGED, currentStatus);
};

export const broadcastPauseAll = (label = 'Paused') => {
    currentStatus = { ...currentStatus, active: true, isPaused: true, label };
    globalObserver.emit(RUN_SYNC_EVENTS.PAUSE_ALL, label);
    globalObserver.emit(RUN_SYNC_EVENTS.STATUS_CHANGED, currentStatus);
};

export const broadcastResumeAll = (label = '') => {
    currentStatus = { ...currentStatus, isPaused: false, label };
    globalObserver.emit(RUN_SYNC_EVENTS.RESUME_ALL, label);
    globalObserver.emit(RUN_SYNC_EVENTS.STATUS_CHANGED, currentStatus);
};

export const broadcastStopAll = (reason = 'Stopped by user.') => {
    currentStatus = { active: false, isPaused: false, source: null, label: '' };
    globalObserver.emit(RUN_SYNC_EVENTS.STOP_ALL, reason);
    globalObserver.emit(RUN_SYNC_EVENTS.STATUS_CHANGED, currentStatus);
};
