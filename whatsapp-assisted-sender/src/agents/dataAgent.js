'use strict';

/**
 * Data agent — owns everything on disk.
 *
 *  - Imports the contacts, the send log, the message texts and the photo from
 *    the original whatsapp_phone_script repo (read-only: the old repo is never
 *    modified).
 *  - Keeps this project's own send log in the SAME format as the old
 *    config/broadcast-log.json, so the two are interchangeable.
 *  - Builds the queue: everyone the old tool or this one has not reached yet.
 *
 * Status per "sheet|number":
 *   sent             done, skipped
 *   not_on_whatsapp  done, skipped
 *   sending          old tool died mid-send: uncertain, skipped (check by hand)
 *   error            retried
 */

const fs = require('fs');
const path = require('path');
const P = require('../lib/paths');
const { readJson, writeJsonAtomic } = require('../lib/store');
const { selectRecipients, renderMessage } = require('../lib/messages');

const STATUS = Object.freeze({
    SENDING: 'sending',
    SENT: 'sent',
    NOT_ON_WHATSAPP: 'not_on_whatsapp',
    ERROR: 'error',
});

const keyOf = ({ sheet, number }) => `${sheet}|${number}`;

const isDone = (status) =>
    status === STATUS.SENT || status === STATUS.SENDING || status === STATUS.NOT_ON_WHATSAPP;

class DataAgent {
    constructor(settings) {
        this.settings = settings;
        this.log = null;
    }

    // ---------- import ----------

    /**
     * Copy data in from the old repo. The send log is MERGED (per recipient,
     * the most recent entry wins), so importing again later never loses
     * progress made here.
     */
    importFromSource() {
        const src = path.resolve(P.ROOT, this.settings.sourceRepo ?? '..');
        const cfg = path.join(src, 'config');
        const need = (f) => {
            const full = path.join(cfg, f);
            if (!fs.existsSync(full)) throw new Error(`Not found: ${full}\nSet "sourceRepo" in config/settings.json to the old repo folder.`);
            return full;
        };

        const contacts = readJson(need('contacts.json'));
        const oldSettings = readJson(need('settings.json'), {});
        const oldLog = readJson(path.join(cfg, 'broadcast-log.json'), { startedAt: null, entries: {} });

        writeJsonAtomic(P.CONTACTS_FILE, contacts);

        // Message texts: only written the first time, so your edits here survive a re-import.
        if (!fs.existsSync(P.MESSAGES_FILE)) {
            writeJsonAtomic(P.MESSAGES_FILE, {
                message: oldSettings.broadcastMessage ?? '',
                noAmountMessage: oldSettings.broadcastMessageNoAmount ?? '',
            });
        }

        // Photo.
        const imageMeta = readJson(path.join(cfg, 'broadcast-image.json'));
        let imageFile = null;
        if (imageMeta?.file && fs.existsSync(path.join(cfg, imageMeta.file))) {
            imageFile = `broadcast-image${path.extname(imageMeta.file)}`;
            fs.mkdirSync(P.DATA_DIR, { recursive: true });
            fs.copyFileSync(path.join(cfg, imageMeta.file), path.join(P.DATA_DIR, imageFile));
            writeJsonAtomic(P.IMAGE_META_FILE, { file: imageFile, originalName: imageMeta.fileName ?? null });
        }

        // Merge logs.
        const mine = readJson(P.SEND_LOG_FILE, { startedAt: null, entries: {} });
        const merged = { startedAt: mine.startedAt ?? oldLog.startedAt, entries: { ...mine.entries } };
        let added = 0;
        for (const [key, entry] of Object.entries(oldLog.entries ?? {})) {
            const current = merged.entries[key];
            if (!current || String(entry.at) > String(current.at)) {
                merged.entries[key] = entry;
                added += 1;
            }
        }
        writeJsonAtomic(P.SEND_LOG_FILE, merged);
        this.log = merged;
        return { source: src, entriesFromOldLog: Object.keys(oldLog.entries ?? {}).length, updated: added, imageFile };
    }

    // ---------- loading ----------

    load() {
        if (!fs.existsSync(P.CONTACTS_FILE) || !fs.existsSync(P.MESSAGES_FILE)) {
            throw new Error('No data yet — run:  npm run import');
        }
        this.contacts = readJson(P.CONTACTS_FILE);
        this.messages = readJson(P.MESSAGES_FILE);
        this.log = readJson(P.SEND_LOG_FILE, { startedAt: null, entries: {} });
        const meta = readJson(P.IMAGE_META_FILE);
        this.imagePath = meta?.file ? path.join(P.DATA_DIR, meta.file) : null;
        if (this.imagePath && !fs.existsSync(this.imagePath)) this.imagePath = null;

        const { recipients, perSheet } = selectRecipients(this.contacts, this.settings.sheets, [
            this.messages.message,
            this.messages.noAmountMessage,
        ]);
        this.recipients = recipients;
        this.perSheet = perSheet;
        return this;
    }

    // ---------- status ----------

    /** Same rules as the old tool's broadcastLog.statusOf(). */
    statusOf(recipient) {
        const entries = this.log.entries;
        const own = entries[keyOf(recipient)]?.status;
        if (this.perSheet || own === STATUS.SENT) return own ?? null;
        const others = Object.values(entries)
            .filter((e) => e.number === recipient.number)
            .map((e) => e.status);
        for (const s of [STATUS.SENT, STATUS.SENDING, STATUS.NOT_ON_WHATSAPP]) {
            if (others.includes(s)) return s;
        }
        return own ?? (others.includes(STATUS.ERROR) ? STATUS.ERROR : null);
    }

    queue() {
        return this.recipients.filter((r) => !isDone(this.statusOf(r)));
    }

    summary() {
        const c = { total: this.recipients.length, sent: 0, notOnWhatsapp: 0, uncertain: 0, error: 0, remaining: 0 };
        for (const r of this.recipients) {
            const s = this.statusOf(r);
            if (s === STATUS.SENT) c.sent += 1;
            else if (s === STATUS.NOT_ON_WHATSAPP) c.notOnWhatsapp += 1;
            else if (s === STATUS.SENDING) c.uncertain += 1;
            else {
                if (s === STATUS.ERROR) c.error += 1;
                c.remaining += 1;
            }
        }
        return c;
    }

    uncertain() {
        return this.recipients.filter((r) => this.statusOf(r) === STATUS.SENDING);
    }

    /** Sends made through THIS tool (not the old one), for the pacing limits. */
    assistedSendTimes() {
        return Object.values(this.log.entries)
            .filter((e) => e.status === STATUS.SENT && e.via === 'assisted')
            .map((e) => new Date(e.at).getTime());
    }

    render(recipient) {
        return renderMessage(this.messages.message, recipient, this.messages.noAmountMessage);
    }

    // ---------- writes ----------

    mark(recipient, status, extra = {}) {
        if (!this.log.startedAt) this.log.startedAt = new Date().toISOString();
        this.log.entries[keyOf(recipient)] = {
            status,
            at: new Date().toISOString(),
            name: recipient.name,
            sheet: recipient.sheet,
            number: recipient.number,
            amount: recipient.amount ?? null,
            via: 'assisted',
            ...extra,
        };
        writeJsonAtomic(P.SEND_LOG_FILE, this.log);
    }

    /** Flat report, same shape as the old broadcast_results.json. */
    writeReport() {
        const rows = this.recipients.map((r) => {
            const entry = this.log.entries[keyOf(r)];
            return {
                number: r.number,
                name: r.name,
                sheet: r.sheet,
                amount: r.amount,
                status: this.statusOf(r) ?? 'pending',
                ...(entry?.error ? { error: entry.error } : {}),
                ...(entry?.at ? { at: entry.at } : {}),
                ...(entry?.via ? { via: entry.via } : {}),
            };
        });
        writeJsonAtomic(P.REPORT_FILE, rows);
        return P.REPORT_FILE;
    }
}

module.exports = { DataAgent, STATUS, keyOf };
