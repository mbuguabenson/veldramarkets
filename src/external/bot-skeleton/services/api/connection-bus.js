// Keeps listeners alive across WebSocket reconnects. No imports, so any layer can use it.
let active_api = null;
const message_listeners = new Set();
const restored_listeners = new Set();
const api_listeners = new Set();

const bind = listener => {
    listener.binding?.unsubscribe();
    listener.binding = active_api?.onMessage()?.subscribe(listener.callback) ?? null;
};

export const setActiveApi = api => {
    active_api = api;
    message_listeners.forEach(bind);
    api_listeners.forEach(callback => callback(api));
};

/** Like api.onMessage().subscribe(), but follows the connection when it is replaced. */
export const onApiMessage = callback => {
    const listener = { callback, binding: null };
    message_listeners.add(listener);
    bind(listener);
    return {
        unsubscribe: () => {
            listener.binding?.unsubscribe();
            message_listeners.delete(listener);
        },
    };
};

const register = (set, callback) => {
    set.add(callback);
    return { unsubscribe: () => set.delete(callback) };
};

export const onApiChange = callback => register(api_listeners, callback);

/** Runs after a dropped connection is back and (if logged in) authorised again. */
export const onConnectionRestored = callback => register(restored_listeners, callback);

export const emitConnectionRestored = () => {
    Array.from(restored_listeners).forEach(callback => {
        try {
            callback();
        } catch (error) {
            console.error('[DerivAPI] Could not restore a subscription:', error);
        }
    });
};

export const getReconnectDelay = attempt => Math.min(1000 * 2 ** attempt, 30000);

/**
 * Pings the server. A socket can stay "open" after the network has gone, so no reply means dead.
 * Uses generous timeouts, pauses checks while the tab is hidden (browsers throttle background timers),
 * and requires two consecutive missed pings before tearing down the socket.
 */
export const startHeartbeat = (api, onDead, interval = 30000, timeout = 20000) => {
    const socket = api.connection;
    let reply_timer = null;
    let missed_pings = 0;
    let stopped = false;
    let dead_fired = false;

    const ping_timer = setInterval(() => {
        if (stopped || socket.readyState !== 1 || reply_timer) return;
        // Browsers throttle timers in background tabs; don't mistake throttling for a dead socket.
        if (typeof document !== 'undefined' && document.hidden) {
            missed_pings = 0;
            return;
        }
        reply_timer = setTimeout(() => {
            reply_timer = null;
            if (stopped || (typeof document !== 'undefined' && document.hidden)) return;
            missed_pings += 1;
            if (missed_pings >= 2 && !dead_fired) {
                dead_fired = true;
                stop();
                onDead();
            }
        }, timeout);
        const alive = () => {
            missed_pings = 0;
            if (reply_timer) {
                clearTimeout(reply_timer);
                reply_timer = null;
            }
        };
        // An error reply still proves the link works.
        Promise.resolve(api.send({ ping: 1 })).then(alive, alive);
    }, interval);

    const stop = () => {
        stopped = true;
        clearInterval(ping_timer);
        if (reply_timer) {
            clearTimeout(reply_timer);
            reply_timer = null;
        }
    };
    socket.addEventListener('close', stop);
    return stop;
};

/**
 * Sends a purchase exactly once. If the link drops while waiting, the trade may or may not exist,
 * so it fails with PurchaseUnknown, which must never be retried automatically.
 */
export const sendPurchase = (api, request, unknown_message, timeoutMs = 10000) => {
    const socket = api?.connection;
    if (!socket || socket.readyState !== 1) {
        // Nothing was sent, so the normal retry is safe.
        const error = { code: 'DisconnectError', msg_type: 'buy' };
        return Promise.reject({ name: error.code, msg_type: 'buy', error });
    }
    return new Promise((resolve, reject) => {
        let settled = false;
        let timeout;
        const cleanup = () => {
            socket.removeEventListener('close', failUnknown);
            if (timeout) clearTimeout(timeout);
        };
        const failUnknown = () => {
            if (settled) return;
            settled = true;
            cleanup();
            const error = { code: 'PurchaseUnknown', msg_type: 'buy', message: unknown_message };
            reject({ name: error.code, msg_type: 'buy', error });
        };
        socket.addEventListener('close', failUnknown);
        timeout = setTimeout(failUnknown, timeoutMs);
        let requestPromise;
        try {
            requestPromise = api.send(request);
        } catch (error) {
            settled = true;
            cleanup();
            reject(error);
            return;
        }
        Promise.resolve(requestPromise).then(
            response => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(response);
            },
            error => {
                if (settled) return;
                cleanup();
                if (socket.readyState !== 1) {
                    settled = true;
                    const unknownError = { code: 'PurchaseUnknown', msg_type: 'buy', message: unknown_message };
                    reject({ name: unknownError.code, msg_type: 'buy', error: unknownError });
                } else {
                    settled = true;
                    reject(error);
                }
            }
        );
    });
};
