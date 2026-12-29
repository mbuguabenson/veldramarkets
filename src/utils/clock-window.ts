import React from 'react';

export type TRealClockWindow = {
    startMs: number;
    endMs: number;
    remainingSec: number;
    nowLabel: string;
    startLabel: string;
    endLabel: string;
    windowKey: string;
    progressPct: number;
};

const pad2 = (n: number) => String(Math.floor(Math.max(0, n))).padStart(2, '0');

export const formatClockTime = (ms: number, withSeconds = true): string => {
    const d = new Date(ms);
    const h = pad2(d.getHours());
    const m = pad2(d.getMinutes());
    if (!withSeconds) return `${h}:${m}`;
    return `${h}:${m}:${pad2(d.getSeconds())}`;
};

export const formatCountdown = (seconds: number): string => {
    const s = Math.max(0, Math.floor(seconds));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    return [hrs, mins, secs].map(pad2).join(':');
};

/**
 * Aligns a target window to the real local wall clock (e.g., 60m -> 11:00–12:00,
 * 30m -> 11:00–11:30 / 11:30–12:00, 15m -> :00/:15/:30/:45).
 */
export const getRealClockWindow = (nowMs: number, windowMinutes: number): TRealClockWindow => {
    const safeMins = Math.min(1440, Math.max(1, Math.round(Number(windowMinutes) || 60)));
    const windowMs = safeMins * 60 * 1000;

    const nowDate = new Date(nowMs);
    const midnight = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
    const elapsedToday = Math.max(0, nowMs - midnight);
    const slotIndex = Math.floor(elapsedToday / windowMs);

    const startMs = midnight + slotIndex * windowMs;
    const endMs = startMs + windowMs;
    const remainingSec = Math.max(0, Math.ceil((endMs - nowMs) / 1000));
    const progressPct = Math.min(100, Math.max(0, ((nowMs - startMs) / windowMs) * 100));

    const dateKey = `${nowDate.getFullYear()}-${pad2(nowDate.getMonth() + 1)}-${pad2(nowDate.getDate())}`;
    return {
        startMs,
        endMs,
        remainingSec,
        nowLabel: formatClockTime(nowMs, true),
        startLabel: formatClockTime(startMs, false),
        endLabel: formatClockTime(endMs, false),
        windowKey: `${dateKey}@${safeMins}m#${slotIndex}`,
        progressPct,
    };
};

export const useRealClockWindow = (windowMinutes: string | number): TRealClockWindow => {
    const mins = Math.min(1440, Math.max(1, Math.round(Number(windowMinutes) || 60)));
    const [clock, setClock] = React.useState<TRealClockWindow>(() => getRealClockWindow(Date.now(), mins));

    React.useEffect(() => {
        setClock(getRealClockWindow(Date.now(), mins));
        const id = setInterval(() => {
            setClock(getRealClockWindow(Date.now(), mins));
        }, 1000);
        return () => clearInterval(id);
    }, [mins]);

    return clock;
};
