'use strict';

const path = require('path');
const express = require('express');

const waClient = require('./lib/waClient');
const actions = require('./lib/actions');
const store = require('./lib/store');
const reports = require('./lib/reports');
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
app.use(express.json({ limit: '1mb' }));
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
