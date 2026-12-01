'use strict';

const path = require('path');
const express = require('express');

const waClient = require('./lib/waClient');
const actions = require('./lib/actions');
const store = require('./lib/store');
const reports = require('./lib/reports');
const contacts = require('./lib/contacts');
const sendLog = require('./lib/broadcastLog');
const { parseList } = require('./lib/numbers');
const { subscribe, getHistory, log } = require('./lib/eventBus');

/**
 * Local dashboard for the WhatsApp group tooling. Binds to loopback only: the
 * server drives a logged-in WhatsApp account and has no authentication of its
 * own, so it must never be reachable from the network.
 */

const PORT = Number(process.env.PORT) || 3000;
const HOST = '127.0.0.1';
const SSE_KEEPALIVE_MS = 25000;

const app = express();
// Large enough for a base64-encoded spreadsheet or photo upload.
app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

/** Wrap an async route so rejections become JSON errors instead of hanging. */
const route = (handler) => (req, res) => {
    Promise.resolve(handler(req, res)).catch((error) => {
        res.status(400).json({ ok: false, error: error.message });
    });
};

// --- Connection ---------------------------------------------------------

app.get(
    '/api/status',
    route(async (req, res) => {
        res.json({
            ok: true,
            ...waClient.getState(),
            busy: actions.isBusy(),
            running: actions.getRunning(),
            settings: store.getSettings(),
            numberCount: store.getNumbers().length,
            pendingInvites: actions.getPendingInviteNumbers().length,
        });
    }),
);

app.post(
    '/api/connect',
    route(async (req, res) => {
        res.json({ ok: true, ...waClient.connect() });
    }),
);

app.post(
    '/api/disconnect',
    route(async (req, res) => {
        await waClient.shutdown();
        res.json({ ok: true });
    }),
);

app.post(
    '/api/stop-browser',
    route(async (req, res) => {
        if (actions.isBusy()) {
            throw new Error('An action is running — wait for it to finish first.');
        }
        res.json({ ok: true, ...(await waClient.forceStop()) });
    }),
);

app.post(
    '/api/logout',
    route(async (req, res) => {
        await waClient.logout();
        res.json({ ok: true });
    }),
);

// --- Live events (SSE) --------------------------------------------------

app.get('/api/events', (req, res) => {
    res.set({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);

    for (const event of getHistory()) send(event);
    send({ type: 'status', ...waClient.getState() });

    const unsubscribe = subscribe(send);
    // Browsers drop idle streams; a periodic comment keeps the socket open.
    const keepAlive = setInterval(() => res.write(': ping\n\n'), SSE_KEEPALIVE_MS);

    req.on('close', () => {
        clearInterval(keepAlive);
        unsubscribe();
    });
});

// --- Numbers & settings -------------------------------------------------

app.get(
    '/api/numbers',
    route(async (req, res) => {
        res.json({ ok: true, numbers: store.getNumbers() });
    }),
);

app.post(
    '/api/numbers',
    route(async (req, res) => {
        const { text } = req.body ?? {};
        if (typeof text !== 'string') {
            throw new Error('Body must be { text: string }');
        }
        const parsed = store.saveNumbersFromText(text);
        log(`Saved ${parsed.numbers.length} numbers.`);
        res.json({ ok: true, ...parsed });
    }),
);

app.post(
    '/api/numbers/preview',
    route(async (req, res) => {
        res.json({ ok: true, ...parseList(req.body?.text) });
    }),
);

app.get(
    '/api/settings',
    route(async (req, res) => {
        res.json({ ok: true, settings: store.getSettings() });
    }),
);

app.post(
    '/api/settings',
    route(async (req, res) => {
        const settings = store.saveSettings(req.body ?? {});
        log('Settings saved.');
        res.json({ ok: true, settings });
    }),
);

// --- Personalised broadcast -------------------------------------------

/** Accept either bare base64 or a FileReader data URL. */
const stripDataUrl = (value) => String(value ?? '').replace(/^data:[^,]*,/, '');

app.get(
    '/api/contacts',
    route(async (req, res) => {
        res.json({ ok: true, contacts: contacts.getContacts() });
    }),
);

app.post(
    '/api/contacts/upload',
    route(async (req, res) => {
        const { fileName, base64 } = req.body ?? {};
        const buffer = Buffer.from(stripDataUrl(base64), 'base64');
        if (!buffer.length) throw new Error('Uploaded file is empty.');

        const parsed = contacts.parseWorkbook(buffer);
        const saved = contacts.saveContacts({
            fileName: String(fileName || 'upload'),
            uploadedAt: new Date().toISOString(),
            ...parsed,
        });
        const total = saved.sheets.reduce((n, s) => n + s.contacts.length, 0);
        log(`Loaded ${total} contacts from ${saved.fileName} (${saved.sheets.length} sheets).`);
        res.json({ ok: true, contacts: saved });
    }),
);

app.get(
    '/api/broadcast/image',
    route(async (req, res) => {
        const image = store.getBroadcastImage();
        if (!image) {
            res.status(404).json({ ok: false, error: 'No image uploaded.' });
            return;
        }
        res.set('Cache-Control', 'no-store');
        res.type(image.mimetype).sendFile(image.path);
    }),
);

app.get(
    '/api/broadcast/image/info',
    route(async (req, res) => {
        const image = store.getBroadcastImage();
        res.json({
            ok: true,
            image: image && { fileName: image.fileName, updatedAt: image.updatedAt },
        });
    }),
);

app.post(
    '/api/broadcast/image',
    route(async (req, res) => {
        const { fileName, mimetype, base64 } = req.body ?? {};
        const image = store.saveBroadcastImage({
            fileName,
            mimetype,
            base64: stripDataUrl(base64),
        });
        log(`Broadcast photo set: ${image.fileName}`);
        res.json({ ok: true, image: { fileName: image.fileName, updatedAt: image.updatedAt } });
    }),
);

app.delete(
    '/api/broadcast/image',
    route(async (req, res) => {
        store.clearBroadcastImage();
        res.json({ ok: true });
    }),
);

app.post(
    '/api/actions/broadcast',
    route(async (req, res) => {
        if (actions.isBusy()) {
            throw new Error('Another action is already running.');
        }
        const { sheets, message, noAmountMessage, dryRun } = req.body ?? {};
        if (!Array.isArray(sheets) || !sheets.length) {
            throw new Error('Pick at least one sheet.');
        }
        if (typeof message !== 'string' || !message.trim()) {
            throw new Error('Message is empty.');
        }
        store.saveSettings({
            broadcastMessage: message,
            broadcastMessageNoAmount: String(noAmountMessage ?? ''),
        });
        actions
            .sendBroadcast({
                sheets,
                message,
                noAmountMessage: String(noAmountMessage ?? ''),
                dryRun: Boolean(dryRun),
            })
            .catch((error) => log(`Broadcast failed: ${error.message}`, 'error'));
        res.json({ ok: true, started: 'broadcast' });
    }),
);

app.post(
    '/api/actions/stop',
    route(async (req, res) => {
        const stopping = actions.requestStop();
        if (stopping) log('Stopping after the current message…', 'warn');
        res.json({ ok: true, stopping });
    }),
);

/** Send-log counts for the chosen sheets and messages (for the progress line). */
app.post(
    '/api/broadcast/progress',
    route(async (req, res) => {
        const { sheets, message, noAmountMessage } = req.body ?? {};
        res.json({
            ok: true,
            ...actions.getBroadcastProgress({
                sheets: Array.isArray(sheets) ? sheets : [],
                message: String(message ?? ''),
                noAmountMessage: String(noAmountMessage ?? ''),
            }),
        });
    }),
);

/**
 * Record a message sent by hand (copy-paste from the dashboard) in the same
 * send log the automatic broadcast uses, so both stay in sync.
 * status: "sent" | "not_on_whatsapp" | "undo"
 */
const MANUAL_STATUSES = new Set(['sent', 'not_on_whatsapp', 'undo']);
app.post(
    '/api/broadcast/mark',
    route(async (req, res) => {
        if (actions.getRunning() === 'broadcast') {
            throw new Error('Stop the automatic broadcast before marking by hand.');
        }
        const { sheet, number, name, amount, status } = req.body ?? {};
        if (typeof sheet !== 'string' || !sheet) throw new Error('sheet is required.');
        if (!/^\d{6,15}$/.test(String(number))) throw new Error('number must be digits only.');
        if (!MANUAL_STATUSES.has(status)) throw new Error('Unknown status.');

        const recipient = {
            sheet,
            number: String(number),
            name: String(name ?? ''),
            amount: amount == null ? null : Number(amount),
        };
        if (status === 'undo') sendLog.unmark(recipient);
        else sendLog.mark(recipient, status, { manual: true });
        res.json({ ok: true });
    }),
);

/** Forget who was sent to, so the next Send starts a brand-new broadcast. */
app.delete(
    '/api/broadcast/log',
    route(async (req, res) => {
        if (actions.isBusy()) throw new Error('Stop the running action first.');
        sendLog.resetLog();
        log('Send log cleared — the next Send starts a new broadcast from the beginning.', 'warn');
        res.json({ ok: true });
    }),
);

// --- Actions ------------------------------------------------------------

/** Actions run for minutes; reply immediately and stream progress over SSE. */
const startAction = (name, run) =>
    route(async (req, res) => {
        if (actions.isBusy()) {
            throw new Error('Another action is already running.');
        }
        run().catch((error) => log(`${name} failed: ${error.message}`, 'error'));
        res.json({ ok: true, started: name });
    });

app.post(
    '/api/actions/check',
    startAction('Membership check', () => actions.checkMembership()),
);

app.post(
    '/api/actions/add',
    startAction('Add to group', () => actions.addToGroup()),
);

app.post(
    '/api/actions/invite',
    startAction('Send invites', () => actions.sendInvites()),
);

app.get(
    '/api/pending-invites',
    route(async (req, res) => {
        res.json({ ok: true, numbers: actions.getPendingInviteNumbers() });
    }),
);

// --- Reports ------------------------------------------------------------

app.get(
    '/api/reports',
    route(async (req, res) => {
        res.json({ ok: true, reports: reports.getAll() });
    }),
);

// --- Lifecycle ----------------------------------------------------------

const server = app.listen(PORT, HOST, () => {
    process.stdout.write(
        `\n  WhatsApp dashboard → http://${HOST}:${PORT}\n  Press Ctrl+C to stop.\n\n`,
    );
});

/**
 * Close Chrome gracefully on exit. Without this the profile is killed
 * mid-write and the saved session is lost, forcing a QR scan next start.
 */
let shuttingDown = false;
async function gracefulExit(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(`\nReceived ${signal} — closing browser cleanly…\n`);
    server.close();
    // Let a running broadcast finish its current message (already recorded
    // in the send log) so nothing is left "uncertain" on resume.
    if (actions.requestStop()) {
        process.stdout.write('Stopping broadcast after the current message…\n');
        const deadline = Date.now() + 15000;
        while (actions.isBusy() && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 200));
        }
    }
    try {
        await waClient.shutdown();
    } catch {
        // Best effort: we are exiting regardless.
    }
    process.exit(0);
}

process.on('SIGINT', () => gracefulExit('SIGINT'));
process.on('SIGTERM', () => gracefulExit('SIGTERM'));

module.exports = { app, server };
