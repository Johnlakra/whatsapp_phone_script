'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Durable record of who the current broadcast has reached, so a run that stops
 * partway (Stop button, Ctrl+C, crash, sleep, disconnect) resumes instead of
 * messaging everyone again.
 *
 * Each recipient is keyed "sheet|number". Status:
 *   sending          - written just before the send; if it is still here on
 *                      resume, the process died mid-send and the message may
 *                      or may not have gone ("uncertain"), so it is skipped
 *   sent             - delivered to WhatsApp; skipped on resume
 *   not_on_whatsapp  - skipped on resume (retrying cannot help)
 *   error            - retried on resume
 */

const CONFIG_DIR = path.resolve(__dirname, '..', '..', 'config');
const LOG_FILE = path.join(CONFIG_DIR, 'broadcast-log.json');

const STATUS = Object.freeze({
    SENDING: 'sending',
    SENT: 'sent',
    NOT_ON_WHATSAPP: 'not_on_whatsapp',
    ERROR: 'error',
});

const keyOf = ({ sheet, number }) => `${sheet}|${number}`;

let cache = null;

function emptyLog() {
    return { startedAt: null, entries: {} };
}

function getLog() {
    if (cache) return cache;
    try {
        const parsed = JSON.parse(fs.readFileSync(LOG_FILE, 'utf8'));
        cache = { ...emptyLog(), ...parsed, entries: parsed?.entries ?? {} };
    } catch {
        cache = emptyLog();
    }
    return cache;
}

/** Temp file + rename: a crash mid-write can never leave a half-written log. */
function persist(log) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    const tmp = `${LOG_FILE}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(log, null, 2)}\n`);
    fs.renameSync(tmp, LOG_FILE);
}

/** @param {object} recipient @param {string} status @param {object} [extra] */
function mark(recipient, status, extra = {}) {
    const log = getLog();
    if (!log.startedAt) log.startedAt = new Date().toISOString();
    log.entries[keyOf(recipient)] = {
        status,
        at: new Date().toISOString(),
        name: recipient.name,
        sheet: recipient.sheet,
        number: recipient.number,
        amount: recipient.amount ?? null,
        ...extra,
    };
    persist(log);
}

/** Forget one recipient (undo a manual "sent" / "skip"). */
function unmark(recipient) {
    const log = getLog();
    delete log.entries[keyOf(recipient)];
    persist(log);
}

function resetLog() {
    cache = emptyLog();
    fs.rmSync(LOG_FILE, { force: true });
}

/**
 * Status of one recipient for this broadcast. With one message per number
 * (`perSheet` false), a number counts as done if any of its entries is.
 */
function statusOf(recipient, perSheet) {
    const entries = getLog().entries;
    const own = entries[keyOf(recipient)]?.status;
    if (perSheet || own === STATUS.SENT) return own ?? null;
    const others = Object.values(entries)
        .filter((e) => e.number === recipient.number)
        .map((e) => e.status);
    for (const s of [STATUS.SENT, STATUS.SENDING, STATUS.NOT_ON_WHATSAPP]) {
        if (others.includes(s)) return s;
    }
    return own ?? (others.includes(STATUS.ERROR) ? STATUS.ERROR : null);
}

/** Skip anything that was, or may have been, delivered. */
const isDone = (status) =>
    status === STATUS.SENT ||
    status === STATUS.SENDING ||
    status === STATUS.NOT_ON_WHATSAPP;

/** Counts for the progress line, over the given recipient list. */
function summary(recipients, perSheet) {
    const counts = { sent: 0, error: 0, notOnWhatsapp: 0, uncertain: 0, remaining: 0 };
    for (const r of recipients) {
        const s = statusOf(r, perSheet);
        if (s === STATUS.SENT) counts.sent += 1;
        else if (s === STATUS.SENDING) counts.uncertain += 1;
        else if (s === STATUS.NOT_ON_WHATSAPP) counts.notOnWhatsapp += 1;
        else {
            if (s === STATUS.ERROR) counts.error += 1;
            counts.remaining += 1;
        }
    }
    return { ...counts, total: recipients.length, startedAt: getLog().startedAt };
}

module.exports = { STATUS, keyOf, getLog, mark, unmark, resetLog, statusOf, isDone, summary };
