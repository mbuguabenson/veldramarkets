import React from 'react';

export type TPanelPos = { x: number; y: number };
export type TPanelSize = { width: number; height: number };
export type TResizeDir = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se';

export const RESIZE_DIRS: TResizeDir[] = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'];

const clamp = (val: number, min: number, max: number) => Math.max(min, Math.min(max, val));

const readStoredPos = (key: string): TPanelPos | null => {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
            return { x: parsed.x, y: parsed.y };
        }
    } catch {
        // ignore
    }
    return null;
};

const readStoredSize = (key: string): TPanelSize | null => {
    try {
        const raw = localStorage.getItem(`${key}_size`);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && Number.isFinite(parsed.width) && Number.isFinite(parsed.height)) {
            return { width: parsed.width, height: parsed.height };
        }
    } catch {
        // ignore
    }
    return null;
};

const readStoredBool = (key: string, fallback = false): boolean => {
    try {
        const raw = localStorage.getItem(key);
        if (raw === '1' || raw === 'true') return true;
        if (raw === '0' || raw === 'false') return false;
    } catch {
        // ignore
    }
    return fallback;
};

type TUseDraggablePanelOptions = {
    storageKey: string;
    defaultPos: () => TPanelPos;
    defaultSize?: () => TPanelSize;
    minWidth?: number;
    minHeight?: number;
    margin?: number;
};

export const useDraggablePanel = ({
    storageKey,
    defaultPos,
    defaultSize,
    minWidth = 260,
    minHeight = 200,
    margin = 8,
}: TUseDraggablePanelOptions) => {
    const panelRef = React.useRef<HTMLElement | null>(null);
    const dragRef = React.useRef<{
        pointerId: number;
        startX: number;
        startY: number;
        originX: number;
        originY: number;
    } | null>(null);
    const resizeRef = React.useRef<{
        pointerId: number;
        dir: TResizeDir;
        startX: number;
        startY: number;
        originX: number;
        originY: number;
        originW: number;
        originH: number;
    } | null>(null);

    const [pos, setPos] = React.useState<TPanelPos>(() => readStoredPos(storageKey) || defaultPos());
    const [size, setSize] = React.useState<TPanelSize | null>(() => {
        const saved = readStoredSize(storageKey);
        if (saved) return saved;
        return defaultSize ? defaultSize() : null;
    });
    const [isMinimized, setIsMinimized] = React.useState<boolean>(() =>
        readStoredBool(`${storageKey}_min`, false)
    );
    const [isDragging, setIsDragging] = React.useState(false);
    const [isResizing, setIsResizing] = React.useState(false);

    const clampRect = React.useCallback(
        (candidatePos: TPanelPos, candidateSize: TPanelSize | null) => {
            const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
            const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
            const maxW = Math.max(minWidth, vw - margin * 2);
            const maxH = Math.max(minHeight, vh - margin * 2);

            const effMinW = Math.min(minWidth, maxW);
            const effMinH = Math.min(minHeight, maxH);

            let nextSize = candidateSize;
            if (candidateSize) {
                nextSize = {
                    width: clamp(candidateSize.width, effMinW, maxW),
                    height: clamp(candidateSize.height, effMinH, maxH),
                };
            }

            const el = panelRef.current;
            const w = nextSize ? nextSize.width : el ? el.offsetWidth : 340;
            const h = nextSize ? nextSize.height : el ? Math.min(el.offsetHeight, maxH) : 200;

            const maxX = Math.max(margin, vw - Math.min(w, maxW) - margin);
            const maxY = Math.max(margin, vh - Math.min(h, 64) - margin);
            const nextPos: TPanelPos = {
                x: clamp(candidatePos.x, margin, maxX),
                y: clamp(candidatePos.y, margin, maxY),
            };

            return { pos: nextPos, size: nextSize };
        },
        [margin, minHeight, minWidth]
    );

    // Save position
    React.useEffect(() => {
        try {
            localStorage.setItem(storageKey, JSON.stringify(pos));
        } catch {
            // ignore
        }
    }, [storageKey, pos]);

    // Save size
    React.useEffect(() => {
        if (!size) return;
        try {
            localStorage.setItem(`${storageKey}_size`, JSON.stringify(size));
        } catch {
            // ignore
        }
    }, [storageKey, size]);

    // Save minimized state
    React.useEffect(() => {
        try {
            localStorage.setItem(`${storageKey}_min`, isMinimized ? '1' : '0');
        } catch {
            // ignore
        }
    }, [storageKey, isMinimized]);

    // Re-clamp on resize or orientation change
    React.useEffect(() => {
        const handleResize = () => {
            setSize(prevSize => {
                const clamped = clampRect(pos, prevSize);
                setPos(clamped.pos);
                return clamped.size;
            });
        };
        window.addEventListener('resize', handleResize);
        window.addEventListener('orientationchange', handleResize);
        return () => {
            window.removeEventListener('resize', handleResize);
            window.removeEventListener('orientationchange', handleResize);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [clampRect]);

    // Drag handlers
    const onDragStart = React.useCallback(
        (e: React.PointerEvent<HTMLElement>) => {
            const target = e.target as HTMLElement | null;
            if (target?.closest('button, select, input, a, label, textarea')) return;
            if (e.button !== 0 && e.pointerType === 'mouse') return;

            dragRef.current = {
                pointerId: e.pointerId,
                startX: e.clientX,
                startY: e.clientY,
                originX: pos.x,
                originY: pos.y,
            };
            setIsDragging(true);
            try {
                e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
                // ignore
            }
        },
        [pos.x, pos.y]
    );

    const onDragMove = React.useCallback(
        (e: React.PointerEvent<HTMLElement>) => {
            const state = dragRef.current;
            if (!state || state.pointerId !== e.pointerId) return;
            const dx = e.clientX - state.startX;
            const dy = e.clientY - state.startY;
            const clamped = clampRect({ x: state.originX + dx, y: state.originY + dy }, size);
            setPos(clamped.pos);
        },
        [clampRect, size]
    );

    const onDragEnd = React.useCallback((e: React.PointerEvent<HTMLElement>) => {
        const state = dragRef.current;
        if (!state || state.pointerId !== e.pointerId) return;
        dragRef.current = null;
        setIsDragging(false);
        try {
            e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
            // ignore
        }
    }, []);

    // 8-direction Resize handlers (mouse, touch, stylus)
    const onResizeStart = React.useCallback(
        (dir: TResizeDir) => (e: React.PointerEvent<HTMLElement>) => {
            e.stopPropagation();
            if (e.button !== 0 && e.pointerType === 'mouse') return;
            const el = panelRef.current;
            const rect = el?.getBoundingClientRect();
            const originW = size?.width || rect?.width || 360;
            const originH = size?.height || rect?.height || 460;
            const originX = rect ? rect.left : pos.x;
            const originY = rect ? rect.top : pos.y;

            resizeRef.current = {
                pointerId: e.pointerId,
                dir,
                startX: e.clientX,
                startY: e.clientY,
                originX,
                originY,
                originW,
                originH,
            };
            setIsResizing(true);
            try {
                e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
                // ignore
            }
        },
        [pos.x, pos.y, size]
    );

    const onResizeMove = React.useCallback(
        (e: React.PointerEvent<HTMLElement>) => {
            const st = resizeRef.current;
            if (!st || st.pointerId !== e.pointerId) return;
            e.stopPropagation();

            const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
            const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
            const maxW = Math.max(minWidth, vw - margin * 2);
            const maxH = Math.max(minHeight, vh - margin * 2);
            const effMinW = Math.min(minWidth, maxW);
            const effMinH = Math.min(minHeight, maxH);

            const dx = e.clientX - st.startX;
            const dy = e.clientY - st.startY;

            let nextX = st.originX;
            let nextY = st.originY;
            let nextW = st.originW;
            let nextH = st.originH;

            if (st.dir.includes('e')) {
                nextW = clamp(st.originW + dx, effMinW, vw - st.originX - margin);
            }
            if (st.dir.includes('s')) {
                nextH = clamp(st.originH + dy, effMinH, vh - st.originY - margin);
            }
            if (st.dir.includes('w')) {
                const maxDelta = st.originW - effMinW;
                const minDelta = margin - st.originX;
                const clampedDx = clamp(dx, minDelta, maxDelta);
                nextX = st.originX + clampedDx;
                nextW = st.originW - clampedDx;
            }
            if (st.dir.includes('n')) {
                const maxDelta = st.originH - effMinH;
                const minDelta = margin - st.originY;
                const clampedDy = clamp(dy, minDelta, maxDelta);
                nextY = st.originY + clampedDy;
                nextH = st.originH - clampedDy;
            }

            setPos({ x: Math.round(nextX), y: Math.round(nextY) });
            setSize({ width: Math.round(nextW), height: Math.round(nextH) });
        },
        [margin, minHeight, minWidth]
    );

    const onResizeEnd = React.useCallback((e: React.PointerEvent<HTMLElement>) => {
        const st = resizeRef.current;
        if (!st || st.pointerId !== e.pointerId) return;
        resizeRef.current = null;
        setIsResizing(false);
        try {
            e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
            // ignore
        }
    }, []);

    const getResizeHandleProps = React.useCallback(
        (dir: TResizeDir) => ({
            className: `bb-resize-handle bb-resize-handle--${dir}`,
            onPointerDown: onResizeStart(dir),
            onPointerMove: onResizeMove,
            onPointerUp: onResizeEnd,
            onPointerCancel: onResizeEnd,
            'aria-hidden': true as const,
        }),
        [onResizeEnd, onResizeMove, onResizeStart]
    );

    const style: React.CSSProperties = {
        position: 'fixed',
        left: `${pos.x}px`,
        top: `${pos.y}px`,
        right: 'auto',
        bottom: 'auto',
        ...(size && !isMinimized
            ? {
                  width: `${size.width}px`,
                  height: `${size.height}px`,
                  maxWidth: 'calc(100vw - 16px)',
                  maxHeight: 'calc(100vh - 16px)',
              }
            : {}),
        touchAction: isDragging || isResizing ? 'none' : undefined,
    };

    const dragHandleProps = {
        onPointerDown: onDragStart,
        onPointerMove: onDragMove,
        onPointerUp: onDragEnd,
        onPointerCancel: onDragEnd,
        style: { touchAction: 'none' as const, cursor: isDragging ? 'grabbing' : 'grab' },
    };

    return {
        panelRef,
        style,
        pos,
        size,
        setPos,
        setSize,
        isMinimized,
        setIsMinimized,
        toggleMinimized: () => setIsMinimized(prev => !prev),
        isDragging,
        isResizing,
        dragHandleProps,
        getResizeHandleProps,
    };
};
