import { getSmartEntryPauseTransition } from '../smart-entry-pause';

describe('getSmartEntryPauseTransition', () => {
    it('pauses a running engine while the enabled scanner is not ready', () => {
        expect(
            getSmartEntryPauseTransition(false, {
                enabled: true,
                isPaused: false,
                isRunning: true,
                ready: false,
            })
        ).toEqual({ action: 'pause', pausedByScanner: true });
    });

    it('resumes only a pause initiated by the scanner when the signal is ready again', () => {
        expect(
            getSmartEntryPauseTransition(true, {
                enabled: true,
                isPaused: true,
                isRunning: true,
                ready: true,
            })
        ).toEqual({ action: 'resume', pausedByScanner: false });

        expect(
            getSmartEntryPauseTransition(false, {
                enabled: true,
                isPaused: true,
                isRunning: true,
                ready: true,
            })
        ).toEqual({ action: 'none', pausedByScanner: false });
    });

    it('does not pause a bot before it has started', () => {
        expect(
            getSmartEntryPauseTransition(false, {
                enabled: true,
                isPaused: false,
                isRunning: false,
                ready: false,
            })
        ).toEqual({ action: 'none', pausedByScanner: false });
    });
});
