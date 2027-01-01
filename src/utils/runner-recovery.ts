export type TRunnerRecoveryAction = 'resume' | 'continue' | 'unavailable';

export const getExistingRunnerAction = (isRunning: boolean, isPaused: boolean): TRunnerRecoveryAction => {
    if (isPaused) return 'resume';
    if (isRunning) return 'continue';
    return 'unavailable';
};
