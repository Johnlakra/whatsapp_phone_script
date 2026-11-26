'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Client, LocalAuth } = require('whatsapp-web.js');
const QRCode = require('qrcode');
const { emit, log, LOG_LEVELS } = require('./eventBus');

/**
 * Owns the single WhatsApp client for the whole server process.
 *
 * Why a singleton: LocalAuth points Chrome at one user-data directory
 * (.wwebjs_auth/session). Two clients on the same directory corrupt the
 * profile, which is what forces a fresh QR scan on every run.
 */

const STATUS = Object.freeze({
    DISCONNECTED: 'disconnected',
    STARTING: 'starting',
    QR: 'qr',
    AUTHENTICATED: 'authenticated',
    READY: 'ready',
    ERROR: 'error',
});

let client = null;
let status = STATUS.DISCONNECTED;
let qrDataUrl = null;
let lastError = null;
let readyWaiters = [];

function setStatus(next, extra = {}) {
    status = next;
    if (next !== STATUS.QR) qrDataUrl = null;
    if (next !== STATUS.ERROR) lastError = null;
    emit({ type: 'status', status, qr: qrDataUrl, error: lastError, ...extra });
}

function getState() {
    return { status, qr: qrDataUrl, error: lastError };
}

function settleReadyWaiters(error) {
    const waiters = readyWaiters;
    readyWaiters = [];
    for (const { resolve, reject } of waiters) {
        error ? reject(error) : resolve(client);
    }
}

function attachHandlers(instance) {
    instance.on('qr', async (qr) => {
        try {
            qrDataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 320 });
        } catch {
            qrDataUrl = null;
        }
        status = STATUS.QR;
        emit({ type: 'status', status, qr: qrDataUrl, error: null });
        log(
            'QR code ready — scan it with WhatsApp on your phone.',
            LOG_LEVELS.WARN,
        );
    });

    instance.on('authenticated', () => {
        setStatus(STATUS.AUTHENTICATED);
        log('Authenticated.', LOG_LEVELS.SUCCESS);
    });

    instance.on('ready', () => {
        setStatus(STATUS.READY);
        log('WhatsApp is connected and ready.', LOG_LEVELS.SUCCESS);
        settleReadyWaiters(null);
    });

    instance.on('auth_failure', (message) => {
        lastError = message || 'Authentication failed';
        setStatus(STATUS.ERROR, { error: lastError });
        log(`Authentication failed: ${lastError}`, LOG_LEVELS.ERROR);
        settleReadyWaiters(new Error(lastError));
    });

    instance.on('disconnected', (reason) => {
        log(`Disconnected: ${reason}`, LOG_LEVELS.WARN);
        client = null;
        setStatus(STATUS.DISCONNECTED);
        settleReadyWaiters(new Error(`Disconnected: ${reason}`));
    });
}

/** Start the client if it is not already running. Resolves immediately. */
function connect() {
    if (client) return getState();

    setStatus(STATUS.STARTING);
    log('Starting WhatsApp client…');

    client = new Client({
        authStrategy: new LocalAuth(),
        puppeteer: {
            // headless: the browser window is noise now that the UI shows the QR.
            headless: true,
            args: ['--no-sandbox', '--disable-setuid-sandbox'],
        },
    });

    attachHandlers(client);

    const instance = client;
    instance.initialize().catch(async (error) => {
        const message = error?.message ?? String(error);
        if (client === instance) client = null;
        // initialize() can fail after Chrome launched; close it, or the orphan
        // keeps the profile locked and every later start is refused.
        try {
            await instance.destroy();
        } catch {
            // Browser may never have started.
        }
        lastError = message;
        setStatus(STATUS.ERROR, { error: lastError });
        log(`Failed to start: ${message}`, LOG_LEVELS.ERROR);
        settleReadyWaiters(error instanceof Error ? error : new Error(message));
    });

    return getState();
}

/**
 * Resolve once the client is READY, starting it if needed.
 * @param {number} timeoutMs
 * @returns {Promise<Client>}
 */
function whenReady(timeoutMs = 120000) {
    if (status === STATUS.READY && client) return Promise.resolve(client);

    connect();

    return new Promise((resolve, reject) => {
        const onResolve = (value) => {
            clearTimeout(timer);
            resolve(value);
        };
        const onReject = (error) => {
            clearTimeout(timer);
            reject(error);
        };

        const timer = setTimeout(() => {
            readyWaiters = readyWaiters.filter((w) => w.resolve !== onResolve);
            reject(
                new Error(
                    'Timed out waiting for WhatsApp to become ready. Scan the QR code, then retry.',
                ),
            );
        }, timeoutMs);

        readyWaiters = [
            ...readyWaiters,
            { resolve: onResolve, reject: onReject },
        ];
    });
}

/**
 * Close the browser gracefully WITHOUT unlinking the phone.
 *
 * This is the counterpart the original scripts lacked: they called
 * process.exit() while Chrome was still writing, so WhatsApp's auth keys in
 * IndexedDB never flushed and the next run had to scan a QR again.
 */
async function shutdown() {
    if (!client) return;
    const instance = client;
    client = null;
    try {
        await instance.destroy();
        log('Browser closed cleanly (session kept).');
    } catch (error) {
        log(`Error while closing browser: ${error.message}`, LOG_LEVELS.WARN);
    }
    setStatus(STATUS.DISCONNECTED);
}

/**
 * Unlink this device and delete the saved session, forcing a fresh QR next time.
 */
async function logout() {
    if (!client) {
        throw new Error('Not connected — nothing to log out of.');
    }
    const instance = client;
    client = null;
    try {
        // logout() unlinks the device; destroy() then closes the browser.
        await instance.logout();
        log(
            'Logged out — device unlinked and session cleared.',
            LOG_LEVELS.SUCCESS,
        );
    } finally {
        try {
            await instance.destroy();
        } catch {
            // Browser may already be gone after logout; not an error.
        }
        setStatus(STATUS.DISCONNECTED);
    }
}

/** The Chrome profile LocalAuth uses (default dataPath, resolved from cwd). */
const SESSION_DIR = path.resolve('.wwebjs_auth', 'session');

/** PIDs of Chrome processes launched with our session profile. */
function findSessionBrowserPids() {
    let output = '';
    try {
        output = execFileSync('ps', ['-axww', '-o', 'pid=,command='], {
            encoding: 'utf8',
        });
    } catch {
        return [];
    }
    return output
        .split('\n')
        .filter((line) => line.includes(`--user-data-dir=${SESSION_DIR}`))
        .map((line) => Number.parseInt(line.trim(), 10))
        .filter((pid) => Number.isInteger(pid) && pid !== process.pid);
}

const isAlive = (pid) => {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
};

/**
 * Stop every browser holding the session profile, including orphans left by
 * earlier crashes or runs. The saved login is kept.
 * @returns {Promise<{killed: number}>}
 */
async function forceStop() {
    await shutdown();

    const pids = findSessionBrowserPids();
    for (const pid of pids) {
        try {
            process.kill(pid, 'SIGTERM');
        } catch {
            // Already gone.
        }
    }
    // Give Chrome a moment to flush the profile, then force anything left.
    const deadline = Date.now() + 5000;
    while (pids.some(isAlive) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 200));
    }
    for (const pid of pids.filter(isAlive)) {
        try {
            process.kill(pid, 'SIGKILL');
        } catch {
            // Already gone.
        }
    }

    // A killed Chrome leaves its lock behind; clear it so the next start works.
    for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
        fs.rmSync(path.join(SESSION_DIR, name), { force: true });
    }

    log(
        pids.length
            ? `Stopped ${pids.length} leftover browser process(es). You can connect again.`
            : 'No browser was running. You can connect again.',
        LOG_LEVELS.SUCCESS,
    );
    setStatus(STATUS.DISCONNECTED);
    return { killed: pids.length };
}

module.exports = {
    connect,
    whenReady,
    shutdown,
    forceStop,
    logout,
    getState,
    STATUS,
};
