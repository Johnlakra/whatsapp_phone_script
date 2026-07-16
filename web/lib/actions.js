'use strict';

const fs = require('fs');
const path = require('path');
const { whenReady } = require('./waClient');
const { log, emit, LOG_LEVELS } = require('./eventBus');
const { getSettings, getNumbers, ROOT } = require('./store');
const { toChatId, isSamePerson } = require('./numbers');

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

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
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
                await sleep(settings.delayBetweenMessagesMs);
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

module.exports = {
    checkMembership,
    addToGroup,
    sendInvites,
    getPendingInviteNumbers,
    isBusy,
    ADD_CODE,
};
