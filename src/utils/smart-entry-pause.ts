import React from 'react';

type TSmartEntryPauseInput = {
    enabled: boolean;
    isPaused: boolean;
    isRunning: boolean;
    ready: boolean;
};

type TSmartEntryPauseTransition = {
    action: 'none' | 'pause' | 'resume';
    pausedByScanner: boolean;
};

export const getSmartEntryPauseTransition = (
    pausedByScanner: boolean,
    { enabled, isPaused, isRunning, ready }: TSmartEntryPauseInput
): TSmartEntryPauseTransition => {
    if (!isRunning) return { action: 'none', pausedByScanner: false };

    if (!enabled) {
        return {
            action: pausedByScanner && isPaused ? 'resume' : 'none',
            pausedByScanner: false,
        };
    }

    if (!ready && !isPaused) return { action: 'pause', pausedByScanner: true };
    if (ready && pausedByScanner) {
        return {
            action: isPaused ? 'resume' : 'none',
            pausedByScanner: false,
        };
    }

    return { action: 'none', pausedByScanner };
};

type TUseSmartEntryPauseProps = TSmartEntryPauseInput & {
    onPause: () => void;
    onResume: () => void;
};

export const useSmartEntryEnginePause = ({
    enabled,
    isPaused,
    isRunning,
    onPause,
    onResume,
    ready,
}: TUseSmartEntryPauseProps) => {
    const pausedByScannerRef = React.useRef(false);

    React.useEffect(() => {
        const transition = getSmartEntryPauseTransition(pausedByScannerRef.current, {
            enabled,
            isPaused,
            isRunning,
            ready,
        });
        pausedByScannerRef.current = transition.pausedByScanner;

        if (transition.action === 'pause') onPause();
        if (transition.action === 'resume') onResume();
    }, [enabled, isPaused, isRunning, onPause, onResume, ready]);
};
