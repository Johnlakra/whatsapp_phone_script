'use strict';

const { EventEmitter } = require('events');

/**
 * Process-wide bus carrying log lines, status changes and action results from
 * the WhatsApp client to any connected browser (via SSE in server.js).
 *
 * Kept deliberately tiny: the server is single-user and local, so there is no
 * need for per-connection channels.
 */
const bus = new EventEmitter();

// Several browser tabs may listen at once; the default cap of 10 is low enough
// to produce spurious leak warnings during reloads.
bus.setMaxListeners(50);

const EVENT = 'event';

const LOG_LEVELS = Object.freeze({
    INFO: 'info',
    SUCCESS: 'success',
    WARN: 'warn',
    ERROR: 'error',
});

/** Ring buffer so a newly opened tab can render recent history immediately. */
const MAX_HISTORY = 500;
let history = [];

function emit(event) {
    const stamped = { ...event, at: new Date().toISOString() };
    history = [...history, stamped].slice(-MAX_HISTORY);
    bus.emit(EVENT, stamped);
    return stamped;
}

function log(message, level = LOG_LEVELS.INFO) {
    return emit({ type: 'log', level, message });
}

function getHistory() {
    return history;
}

function clearHistory() {
    history = [];
}

function subscribe(listener) {
    bus.on(EVENT, listener);
    return () => bus.off(EVENT, listener);
}

module.exports = { emit, log, subscribe, getHistory, clearHistory, LOG_LEVELS };
