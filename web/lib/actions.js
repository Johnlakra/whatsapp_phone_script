'use strict';

const fs = require('fs');
const path = require('path');
const { whenReady } = require('./waClient');
const { log, emit, LOG_LEVELS } = require('./eventBus');
const { MessageMedia } = require('whatsapp-web.js');
const { getSettings, getNumbers, getBroadcastImage, ROOT } = require('./store');
const { toChatId, isSamePerson } = require('./numbers');
const {
    getContacts,
    selectRecipients,
    renderMessage,
    usesPlanFields,
} = require('./contacts');
const sendLog = require('./broadcastLog');

/**
 * The three operations the CLI scripts performed, as log-streaming async
 * functions. Report file names and shapes match the original scripts so
 * existing reports stay readable.
 */

/** addParticipants result codes, per whatsapp-web.js. */
const ADD_CODE = Object.freeze({
    ADDED: 200,
    INVITE_SENT: 403, // privacy settings blocked the add; invite card DMed instead
    NOT_ON_WHATSAPP: 404,
    RECENTLY_LEFT: 408,
    ALREADY_MEMBER: 409,
});

let running = null; // name of the in-flight action, or null

function isBusy() {
    return running !== null;
}

/** Name of the in-flight action ("broadcast", "add", …) or null. */
function getRunning() {
    return running;
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Random wait (ms) between the configured min and max DM delays. */
function randomMessageDelay(settings) {
    const min = Number(settings.delayBetweenMessagesMs) || 0;
    const max = Math.max(min, Number(settings.delayBetweenMessagesMaxMs) || min);
    return Math.round(min + Math.random() * (max - min));
}

function writeReport(fileName, contents) {
    fs.writeFileSync(path.join(ROOT, fileName), contents);
    log(`Saved ${fileName}`, LOG_LEVELS.SUCCESS);
}

/** Serialise actions: two concurrent runs would trip WhatsApp's rate limits. */
async function withLock(name, fn) {
    if (running) {
        throw new Error(
            `"${running}" is already running — wait for it to finish.`,
        );
    }
    running = name;
    emit({ type: 'busy', running });
    try {
        return await fn();
    } finally {
        running = null;
        emit({ type: 'busy', running: null });
    }
}

async function resolveGroup(client, groupId) {
    const chat = await client.getChatById(groupId);
    if (!chat) throw new Error(`Group ${groupId} not found on this account.`);
    if (!chat.isGroup) throw new Error(`${groupId} is not a group chat.`);
    return chat;
}

/**
 * Compare the saved number list against the group's participants.
 */
async function checkMembership() {
    return withLock('check', async () => {
        const settings = getSettings();
        const registered = getNumbers();
        log(`Checking ${registered.length} numbers against the group…`);

        const client = await whenReady();
        const chat = await resolveGroup(client, settings.groupId);

        const groupName = chat.name || settings.groupId;
        log(`Group: ${groupName} — ${chat.participants.length} participants.`);

        const memberDigits = chat.participants.map((p) => {
            const id = p.id?._serialized || p.id?.user || '';
            return String(id).split('@')[0].replace(/\D/g, '');
        });

        const inGroup = [];
        const notInGroup = [];
        for (const number of registered) {
            const found = memberDigits.some((m) => isSamePerson(m, number));
            (found ? inGroup : notInGroup).push(number);
        }

        log(
            `In group: ${inGroup.length} · Missing: ${notInGroup.length}`,
            notInGroup.length ? LOG_LEVELS.WARN : LOG_LEVELS.SUCCESS,
        );
        for (const number of notInGroup) {
            log(`Missing: +${number}`, LOG_LEVELS.WARN);
        }

        const report = {
            timestamp: new Date().toISOString(),
            groupName,
            totalParticipants: chat.participants.length,
            totalRegistered: registered.length,
            inGroup: inGroup.length,
            notInGroup: notInGroup.length,
            membersInGroup: inGroup.map((n) => `+${n}`),
            membersNotInGroup: notInGroup.map((n) => `+${n}`),
        };
        writeReport(
            'membership_check_report.json',
            `${JSON.stringify(report, null, 2)}\n`,
        );

        if (notInGroup.length) {
            const lines = [
                `MEMBERS NOT IN GROUP (${notInGroup.length} people)`,
                '='.repeat(60),
                '',
                ...notInGroup.map((n, i) => `${i + 1}. +${n}`),
                '',
                '='.repeat(60),
                '',
                'Group Link to send them:',
                settings.inviteLink,
                '',
            ];
            writeReport('missing_members.txt', lines.join('\n'));
        }

        const result = { ...report, missing: notInGroup };
        emit({ type: 'result', action: 'check', result });
        return result;
    });
}

function describeAddStatus(number, code, message) {
    switch (code) {
        case ADD_CODE.ADDED:
            return { level: LOG_LEVELS.SUCCESS, text: `Added: +${number}` };
        case ADD_CODE.INVITE_SENT:
            return {
                level: LOG_LEVELS.WARN,
                text: `Invite card sent: +${number} (must accept)`,
            };
        case ADD_CODE.NOT_ON_WHATSAPP:
            return {
                level: LOG_LEVELS.ERROR,
                text: `Not on WhatsApp: +${number}`,
            };
        case ADD_CODE.RECENTLY_LEFT:
            return {
                level: LOG_LEVELS.ERROR,
                text: `Recently left: +${number}`,
            };
        case ADD_CODE.ALREADY_MEMBER:
            return {
                level: LOG_LEVELS.INFO,
                text: `Already in group: +${number}`,
            };
        default:
            return {
                level: LOG_LEVELS.ERROR,
                text: `Failed: +${number} — code ${code}: ${message ?? ''}`,
            };
    }
}

/**
 * Add numbers to the group. WhatsApp auto-DMs an invite card to anyone whose
 * privacy settings block being added directly.
 * @param {string[]} [targets] defaults to the whole saved list
 */
async function addToGroup(targets) {
    return withLock('add', async () => {
        const settings = getSettings();
        const numbers = targets?.length ? targets : getNumbers();
        log(`Adding ${numbers.length} numbers to the group…`);

        const client = await whenReady();
        const chat = await resolveGroup(client, settings.groupId);
        log(`Group: ${chat.name || settings.groupId}`);

        const results = [];
        for (const [index, number] of numbers.entries()) {
            const label = `[${index + 1}/${numbers.length}]`;
            try {
                const chatId = toChatId(number);
                const response = await chat.addParticipants([chatId], {
                    autoSendInviteV4: true,
                    comment: settings.inviteMessage.split('\n')[0],
                });

                const status = response?.[chatId];
                if (status) {
                    const { level, text } = describeAddStatus(
                        number,
                        status.code,
                        status.message,
                    );
                    log(`${label} ${text}`, level);
                    results.push({ number, ...status });
                } else {
                    log(`${label} Added: +${number}`, LOG_LEVELS.SUCCESS);
                    results.push({ number, code: ADD_CODE.ADDED });
                }
            } catch (error) {
                log(
                    `${label} Error on +${number}: ${error.message}`,
                    LOG_LEVELS.ERROR,
                );
                results.push({ number, error: error.message });
            }

            if (index < numbers.length - 1) {
                await sleep(settings.delayBetweenAddsMs);
            }
        }

        writeReport(
            'discipleship_add_results.json',
            `${JSON.stringify(results, null, 2)}\n`,
        );
        emit({ type: 'result', action: 'add', result: results });
        return results;
    });
}

/**
 * A person still needs the invite link DMed if the add did not succeed and no
 * invite card was delivered for them.
 */
function needsInvite(row) {
    if (!row?.number) return false;
    if (row.error) return true;
    switch (row.code) {
        case ADD_CODE.ADDED:
        case ADD_CODE.NOT_ON_WHATSAPP:
        case ADD_CODE.ALREADY_MEMBER:
            return false;
        case ADD_CODE.INVITE_SENT:
            return row.isInviteV4Sent !== true;
        default:
            return true;
    }
}

/** Numbers from the last add run that still need the link, for the UI to offer. */
function getPendingInviteNumbers() {
    const file = path.join(ROOT, 'discipleship_add_results.json');
    if (!fs.existsSync(file)) return [];
    try {
        const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!Array.isArray(rows)) return [];
        return [...new Set(rows.filter(needsInvite).map((r) => r.number))];
    } catch {
        return [];
    }
}

/**
 * DM the group invite link. Works even when someone blocks group-adds, because
 * it is an ordinary message.
 * @param {string[]} [targets] defaults to whoever the last add run failed on
 */
async function sendInvites(targets) {
    return withLock('invite', async () => {
        const settings = getSettings();
        const numbers = targets?.length ? targets : getPendingInviteNumbers();

        if (!numbers.length) {
            throw new Error(
                'No numbers to invite. Run "Add to group" first, or pick numbers explicitly.',
            );
        }

        const message = `${settings.inviteMessage}\n${settings.inviteLink}`;
        log(`Sending the invite link to ${numbers.length} people…`);

        const client = await whenReady();
        const results = [];

        for (const [index, number] of numbers.entries()) {
            const label = `[${index + 1}/${numbers.length}]`;
            try {
                // Confirm the number is on WhatsApp before messaging it.
                const numberId = await client.getNumberId(number);
                if (!numberId) {
                    log(
                        `${label} Not on WhatsApp: +${number}`,
                        LOG_LEVELS.ERROR,
                    );
                    results.push({ number, status: 'not_on_whatsapp' });
                } else {
                    await client.sendMessage(numberId._serialized, message);
                    log(`${label} Invite sent: +${number}`, LOG_LEVELS.SUCCESS);
                    results.push({ number, status: 'sent' });
                }
            } catch (error) {
                log(
                    `${label} Error on +${number}: ${error.message}`,
                    LOG_LEVELS.ERROR,
                );
                results.push({ number, status: 'error', error: error.message });
            }

            if (index < numbers.length - 1) {
                await sleep(randomMessageDelay(settings));
            }
        }

        writeReport(
            'invite_send_results.json',
            `${JSON.stringify(results, null, 2)}\n`,
        );
        emit({ type: 'result', action: 'invite', result: results });
        return results;
    });
}

let stopRequested = false;
let wakeSleeper = null;

/** Ask the running broadcast to stop after the message in flight. */
function requestStop() {
    if (running !== 'broadcast') return false;
    stopRequested = true;
    wakeSleeper?.();
    return true;
}

/** Like sleep(), but returns early when a stop is requested. */
function stoppableSleep(ms) {
    return new Promise((resolve) => {
        const timer = setTimeout(done, ms);
        function done() {
            clearTimeout(timer);
            wakeSleeper = null;
            resolve();
        }
        wakeSleeper = done;
    });
}

/** Errors in a row that mean WhatsApp is down or rate-limiting: pause the run. */
const MAX_CONSECUTIVE_ERRORS = 5;

/** The report reflects every recipient's latest state from the durable log. */
function writeBroadcastReport(recipients, perSheet, { quiet = false } = {}) {
    const rows = recipients.map((r) => {
        const entry = sendLog.getLog().entries[sendLog.keyOf(r)];
        return {
            number: r.number,
            name: r.name,
            sheet: r.sheet,
            amount: r.amount,
            status: sendLog.statusOf(r, perSheet) ?? 'pending',
            ...(entry?.error ? { error: entry.error } : {}),
            ...(entry?.at ? { at: entry.at } : {}),
        };
    });
    const contents = `${JSON.stringify(rows, null, 2)}\n`;
    if (quiet) fs.writeFileSync(path.join(ROOT, 'broadcast_results.json'), contents);
    else writeReport('broadcast_results.json', contents);
    return rows;
}

/** Recipients plus the "one message per sheet entry" flag, as the UI computes them. */
function broadcastRecipients(sheets, templates) {
    return {
        recipients: selectRecipients(getContacts(), sheets ?? [], templates),
        perSheet: usesPlanFields(...templates),
    };
}

/** Progress counts for the dashboard. */
function getBroadcastProgress({ sheets, message, noAmountMessage = '' }) {
    const { recipients, perSheet } = broadcastRecipients(sheets, [message, noAmountMessage]);
    return {
        ...sendLog.summary(recipients, perSheet),
        statuses: Object.fromEntries(
            recipients.map((r) => [sendLog.keyOf(r), sendLog.statusOf(r, perSheet)]),
        ),
    };
}

/**
 * Send each contact from the uploaded spreadsheet the same photo with a
 * personalised caption, as a single message.
 *
 * Resumable: every send is recorded in config/broadcast-log.json as it
 * happens, and anyone already sent (or possibly sent) is skipped, so pressing
 * Send again after a stop or crash continues where it left off.
 * @param {{sheets: string[], message: string, noAmountMessage?: string, dryRun?: boolean}} options
 */
async function sendBroadcast({ sheets, message, noAmountMessage = '', dryRun = false }) {
    return withLock('broadcast', async () => {
        stopRequested = false;
        const settings = getSettings();
        const template = String(message ?? '');
        if (!template.trim()) throw new Error('Broadcast message is empty.');

        const noAmountTemplate = String(noAmountMessage ?? '');
        const { recipients, perSheet } = broadcastRecipients(sheets, [
            template,
            noAmountTemplate,
        ]);
        if (!recipients.length) {
            throw new Error('No recipients: upload an Excel file and pick at least one sheet.');
        }

        const todo = recipients.filter((r) => !sendLog.isDone(sendLog.statusOf(r, perSheet)));
        const before = sendLog.summary(recipients, perSheet);
        const emitProgress = () =>
            emit({ type: 'progress', action: 'broadcast', progress: sendLog.summary(recipients, perSheet) });

        if (todo.length < recipients.length) {
            log(
                `Resuming: ${before.sent} already sent, ${before.notOnWhatsapp} not on WhatsApp` +
                    `${before.uncertain ? `, ${before.uncertain} uncertain (skipped — check them manually)` : ''}` +
                    ` — ${todo.length} remaining.`,
                LOG_LEVELS.WARN,
            );
        }
        if (!todo.length) {
            log('Everyone in this broadcast has already been sent to. Use "Start a new broadcast" to send again.', LOG_LEVELS.SUCCESS);
            emitProgress();
            return { done: true };
        }

        const image = getBroadcastImage();
        if (!image) {
            log('No photo attached — sending text only.', LOG_LEVELS.WARN);
        }

        const withoutAmount = todo.filter((r) => r.amount == null).length;
        log(
            `${dryRun ? 'Dry run: would send' : 'Sending'} ${image ? 'photo + ' : ''}message to ${todo.length} people…`,
        );
        if (withoutAmount) {
            log(
                `${withoutAmount} of them have no amount in the sheet and get the ${noAmountTemplate.trim() ? '"no amount" message' : 'main message without its {amount} lines'}.`,
            );
        }

        if (dryRun) {
            for (const [index, r] of todo.entries()) {
                log(
                    `[${index + 1}/${todo.length}] +${r.number} (${r.name}, ${r.plan}, ${r.amount == null ? 'no amount' : `₹${r.amount}`}): ${renderMessage(template, r, noAmountTemplate).replace(/\s+/g, ' ').slice(0, 140)}`,
                );
            }
            log('Dry run finished — nothing was sent.', LOG_LEVELS.SUCCESS);
            emit({ type: 'result', action: 'broadcast', result: { dryRun: true } });
            return { dryRun: true, count: todo.length };
        }

        const client = await whenReady();
        const media = image ? MessageMedia.fromFilePath(image.path) : null;
        let consecutiveErrors = 0;
        let attempted = 0;
        let pausedReason = null;

        for (const [index, recipient] of todo.entries()) {
            if (stopRequested) {
                pausedReason = 'Stopped';
                break;
            }
            const { number, name } = recipient;
            const label = `[${index + 1}/${todo.length}]`;
            const caption = renderMessage(template, recipient, noAmountTemplate);
            attempted += 1;
            try {
                const numberId = await client.getNumberId(number);
                if (!numberId) {
                    sendLog.mark(recipient, sendLog.STATUS.NOT_ON_WHATSAPP);
                    log(`${label} Not on WhatsApp: +${number} (${name})`, LOG_LEVELS.ERROR);
                } else {
                    // Recorded before sending: if we die mid-send this entry
                    // stays "sending" and is skipped on resume, never resent.
                    sendLog.mark(recipient, sendLog.STATUS.SENDING);
                    if (media) {
                        await client.sendMessage(numberId._serialized, media, { caption });
                    } else {
                        await client.sendMessage(numberId._serialized, caption);
                    }
                    sendLog.mark(recipient, sendLog.STATUS.SENT);
                    log(`${label} Sent: +${number} (${name})`, LOG_LEVELS.SUCCESS);
                }
                consecutiveErrors = 0;
            } catch (error) {
                sendLog.mark(recipient, sendLog.STATUS.ERROR, { error: error.message });
                log(`${label} Error on +${number} (${name}): ${error.message}`, LOG_LEVELS.ERROR);
                consecutiveErrors += 1;
            }
            emitProgress();

            if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
                pausedReason = `Paused after ${MAX_CONSECUTIVE_ERRORS} errors in a row — check the WhatsApp connection`;
                break;
            }
            if (attempted % 25 === 0) writeBroadcastReport(recipients, perSheet, { quiet: true });

            if (index < todo.length - 1 && !stopRequested) {
                await stoppableSleep(randomMessageDelay(settings));
            }
        }
        stopRequested = false;

        const rows = writeBroadcastReport(recipients, perSheet);
        const after = sendLog.summary(recipients, perSheet);
        if (pausedReason) {
            log(
                `${pausedReason}. Sent ${after.sent}/${after.total} so far, ${after.remaining} remaining — press Send to resume.`,
                LOG_LEVELS.WARN,
            );
        } else {
            log(
                `Broadcast done: ${after.sent}/${after.total} sent` +
                    `${after.error ? `, ${after.error} failed (press Send to retry them)` : ''}` +
                    `${after.notOnWhatsapp ? `, ${after.notOnWhatsapp} not on WhatsApp` : ''}` +
                    `${after.uncertain ? `, ${after.uncertain} uncertain` : ''}.`,
                after.sent === after.total ? LOG_LEVELS.SUCCESS : LOG_LEVELS.WARN,
            );
        }
        emitProgress();
        emit({ type: 'result', action: 'broadcast', result: rows });
        return { paused: Boolean(pausedReason), ...after };
    });
}

module.exports = {
    sendBroadcast,
    requestStop,
    getBroadcastProgress,
    checkMembership,
    addToGroup,
    sendInvites,
    getPendingInviteNumbers,
    isBusy,
    getRunning,
    ADD_CODE,
};
