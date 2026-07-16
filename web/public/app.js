'use strict';

/**
 * Dashboard front-end. Talks to the local API and renders the live event
 * stream. No framework: the surface is small and this keeps the page
 * dependency-free.
 */

const $ = (id) => document.getElementById(id);

const els = {
    statusDot: $('status-dot'),
    statusText: $('status-text'),
    connDetail: $('conn-detail'),
    btnConnect: $('btn-connect'),
    btnLogout: $('btn-logout'),
    qrWrap: $('qr-wrap'),
    qrImg: $('qr-img'),
    btnCheck: $('btn-check'),
    btnAdd: $('btn-add'),
    btnInvite: $('btn-invite'),
    pendingBadge: $('pending-badge'),
    numbersInput: $('numbers-input'),
    numbersCount: $('numbers-count'),
    numbersFeedback: $('numbers-feedback'),
    btnSaveNumbers: $('btn-save-numbers'),
    btnReloadNumbers: $('btn-reload-numbers'),
    setGroup: $('set-group'),
    setLink: $('set-link'),
    setMessage: $('set-message'),
    setAddDelay: $('set-add-delay'),
    setMsgDelay: $('set-msg-delay'),
    settingsFeedback: $('settings-feedback'),
    btnSaveSettings: $('btn-save-settings'),
    log: $('log'),
    btnClearLog: $('btn-clear-log'),
    reports: $('reports'),
    btnRefreshReports: $('btn-refresh-reports'),
};

const state = { status: 'disconnected', busy: false, qr: null, error: null };

const STATUS_LABEL = {
    disconnected: 'Disconnected',
    starting: 'Starting…',
    qr: 'Waiting for QR scan',
    authenticated: 'Authenticating…',
    ready: 'Connected',
    error: 'Error',
};

// --- API helpers --------------------------------------------------------

async function api(path, options = {}) {
    const response = await fetch(path, {
        headers: { 'Content-Type': 'application/json' },
        ...options,
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.ok === false) {
        throw new Error(body.error || `Request failed (${response.status})`);
    }
    return body;
}

function setFeedback(el, message, kind = 'info') {
    el.textContent = message;
    el.dataset.kind = kind;
}

/** Built as nodes, not HTML strings: log/report text is untrusted input. */
function renderLogLine({ at, level, message }) {
    const line = document.createElement('div');
    line.className = 'log-line';
    line.dataset.level = level || 'info';

    const time = document.createElement('span');
    time.className = 'log-time';
    time.textContent = new Date(at).toLocaleTimeString();

    const msg = document.createElement('span');
    msg.className = 'log-msg';
    msg.textContent = message;

    line.append(time, msg);
    return line;
}

function appendLog(event) {
    const atBottom =
        els.log.scrollHeight - els.log.scrollTop - els.log.clientHeight < 40;
    els.log.append(renderLogLine(event));
    if (atBottom) els.log.scrollTop = els.log.scrollHeight;
}

// --- Rendering ----------------------------------------------------------

function renderStatus() {
    const { status, error, qr } = state;
    els.statusDot.dataset.status = status;
    els.statusText.textContent = STATUS_LABEL[status] ?? status;

    const connected = status === 'ready';
    els.btnConnect.hidden = connected || status === 'starting';
    els.btnLogout.hidden = !connected;

    els.qrWrap.hidden = !(status === 'qr' && qr);
    if (qr) els.qrImg.src = qr;

    els.connDetail.textContent =
        error ||
        (connected
            ? 'Session is saved — you will not need to scan again unless you log out.'
            : 'Connect to start. The first run needs a QR scan.');

    for (const btn of [els.btnCheck, els.btnAdd, els.btnInvite]) {
        btn.disabled = state.busy;
    }
}

function renderReports(reports) {
    els.reports.replaceChildren();

    for (const report of reports) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = report.label;

        const meta = document.createElement('span');
        meta.className = 'report-meta';
        meta.textContent = report.exists
            ? ` — ${new Date(report.updatedAt).toLocaleString()}`
            : ' — not generated yet';
        summary.append(meta);
        details.append(summary);

        if (report.exists) {
            const pre = document.createElement('pre');
            pre.textContent =
                report.error ??
                report.text ??
                JSON.stringify(report.data, null, 2);
            details.append(pre);
        }
        els.reports.append(details);
    }
}

// --- Loading ------------------------------------------------------------

async function loadNumbers() {
    const { numbers } = await api('/api/numbers');
    els.numbersInput.value = numbers.join('\n');
    els.numbersCount.textContent = `(${numbers.length})`;
}

async function loadSettings() {
    const { settings } = await api('/api/settings');
    els.setGroup.value = settings.groupId;
    els.setLink.value = settings.inviteLink;
    els.setMessage.value = settings.inviteMessage;
    els.setAddDelay.value = settings.delayBetweenAddsMs;
    els.setMsgDelay.value = settings.delayBetweenMessagesMs;
}

async function loadReports() {
    const { reports } = await api('/api/reports');
    renderReports(reports);
}

async function loadPending() {
    const { numbers } = await api('/api/pending-invites');
    els.pendingBadge.hidden = numbers.length === 0;
    els.pendingBadge.textContent = String(numbers.length);
}

async function loadStatus() {
    const status = await api('/api/status');
    Object.assign(state, {
        status: status.status,
        error: status.error,
        qr: status.qr,
        busy: status.busy,
    });
    renderStatus();
}

// --- Events -------------------------------------------------------------

function connectEventStream() {
    const source = new EventSource('/api/events');

    source.onmessage = (message) => {
        const event = JSON.parse(message.data);

        if (event.type === 'log') {
            appendLog(event);
            return;
        }
        if (event.type === 'status') {
            Object.assign(state, {
                status: event.status,
                error: event.error,
                qr: event.qr,
            });
            renderStatus();
            return;
        }
        if (event.type === 'busy') {
            state.busy = Boolean(event.running);
            renderStatus();
            return;
        }
        if (event.type === 'result') {
            loadReports();
            loadPending();
        }
    };

    // EventSource reconnects on its own; just surface the gap to the user.
    source.onerror = () => {
        els.connDetail.textContent =
            'Lost connection to the local server — is it still running?';
    };
}

// --- Wiring -------------------------------------------------------------

/** Run an async handler with the button disabled and errors surfaced. */
function onClick(button, handler, feedbackEl) {
    button.addEventListener('click', async () => {
        button.disabled = true;
        try {
            await handler();
        } catch (error) {
            if (feedbackEl) setFeedback(feedbackEl, error.message, 'error');
            else
                appendLog({
                    at: Date.now(),
                    level: 'error',
                    message: error.message,
                });
        } finally {
            button.disabled = false;
            renderStatus();
        }
    });
}

onClick(els.btnConnect, () => api('/api/connect', { method: 'POST' }));

onClick(els.btnLogout, async () => {
    const confirmed = confirm(
        'Log out and unlink this device?\n\nYou will need to scan a QR code next time.',
    );
    if (!confirmed) return;
    await api('/api/logout', { method: 'POST' });
});

onClick(els.btnCheck, () => api('/api/actions/check', { method: 'POST' }));

onClick(els.btnAdd, async () => {
    const confirmed = confirm(
        'Add every saved number to the group?\n\nWhatsApp rate-limits bulk adds.',
    );
    if (!confirmed) return;
    await api('/api/actions/add', { method: 'POST' });
});

onClick(els.btnInvite, async () => {
    const confirmed = confirm('DM the invite link to everyone still pending?');
    if (!confirmed) return;
    await api('/api/actions/invite', { method: 'POST' });
});

onClick(
    els.btnSaveNumbers,
    async () => {
        const body = JSON.stringify({ text: els.numbersInput.value });
        const result = await api('/api/numbers', { method: 'POST', body });

        const notes = [`Saved ${result.numbers.length} numbers.`];
        if (result.assumedIndia.length) {
            notes.push(
                `${result.assumedIndia.length} assumed Indian (+91 added).`,
            );
        }
        if (result.invalid.length) {
            notes.push(
                `Skipped ${result.invalid.length}: ${result.invalid
                    .map((i) => i.input)
                    .join(', ')}`,
            );
        }

        await loadNumbers();
        setFeedback(
            els.numbersFeedback,
            notes.join(' '),
            result.invalid.length ? 'warn' : 'success',
        );
    },
    els.numbersFeedback,
);

onClick(els.btnReloadNumbers, loadNumbers, els.numbersFeedback);

onClick(
    els.btnSaveSettings,
    async () => {
        const body = JSON.stringify({
            groupId: els.setGroup.value.trim(),
            inviteLink: els.setLink.value.trim(),
            inviteMessage: els.setMessage.value,
            delayBetweenAddsMs: Number(els.setAddDelay.value),
            delayBetweenMessagesMs: Number(els.setMsgDelay.value),
        });
        await api('/api/settings', { method: 'POST', body });
        setFeedback(els.settingsFeedback, 'Settings saved.', 'success');
    },
    els.settingsFeedback,
);

els.btnClearLog.addEventListener('click', () => els.log.replaceChildren());
onClick(els.btnRefreshReports, loadReports);

// --- Boot ---------------------------------------------------------------

async function init() {
    connectEventStream();
    try {
        await Promise.all([
            loadStatus(),
            loadNumbers(),
            loadSettings(),
            loadReports(),
            loadPending(),
        ]);
    } catch (error) {
        els.connDetail.textContent = `Could not load: ${error.message}`;
    }
}

init();
