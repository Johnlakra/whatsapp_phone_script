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
    btnStopBrowser: $('btn-stop-browser'),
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
    setMsgDelayMax: $('set-msg-delay-max'),
    settingsFeedback: $('settings-feedback'),
    btnSaveSettings: $('btn-save-settings'),
    log: $('log'),
    btnClearLog: $('btn-clear-log'),
    reports: $('reports'),
    btnRefreshReports: $('btn-refresh-reports'),
    bcCount: $('bc-count'),
    bcExcel: $('bc-excel'),
    bcFileInfo: $('bc-file-info'),
    bcSheets: $('bc-sheets'),
    bcImage: $('bc-image'),
    bcImagePreview: $('bc-image-preview'),
    btnBcClearImage: $('btn-bc-clear-image'),
    bcMessage: $('bc-message'),
    bcMessageNoAmount: $('bc-message-noamount'),
    bcNoAmountInfo: $('bc-noamount-info'),
    bcPreviewWho: $('bc-preview-who'),
    bcPreviewNoAmount: $('bc-preview-noamount'),
    bcPreviewNoAmountWho: $('bc-preview-noamount-who'),
    bcBubbleTextNoAmount: $('bc-bubble-text-noamount'),
    bcBubbleImg: $('bc-bubble-img'),
    bcBubbleText: $('bc-bubble-text'),
    bcFeedback: $('bc-feedback'),
    btnBcDry: $('btn-bc-dry'),
    btnBcSend: $('btn-bc-send'),
    btnBcStop: $('btn-bc-stop'),
    btnBcReset: $('btn-bc-reset'),
    bcProgress: $('bc-progress'),
    bcRecipientsMeta: $('bc-recipients-meta'),
    bcRecipientsBody: $('bc-recipients-body'),
    bcSkipped: $('bc-skipped'),
    bcSkippedMeta: $('bc-skipped-meta'),
    bcSkippedBody: $('bc-skipped-body'),
};

/** Parsed spreadsheet from the server, and the sheets ticked in the UI. */
const broadcast = { contacts: null, selected: new Set(), hasImage: false, progress: null };

const SEND_STATUS_LABEL = {
    sent: '✓ sent',
    error: '✗ failed (will retry)',
    not_on_whatsapp: 'not on WhatsApp',
    sending: '? uncertain',
};

const state = { status: 'disconnected', busy: false, running: null, qr: null, error: null };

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

    for (const btn of [els.btnCheck, els.btnAdd, els.btnInvite, els.btnBcDry, els.btnBcSend]) {
        btn.disabled = state.busy;
    }
    els.btnBcStop.hidden = state.running !== 'broadcast';
    els.btnBcReset.disabled = state.busy;
}

// --- Broadcast ----------------------------------------------------------

/** Mirrors planFromSheetName() in web/lib/contacts.js (for older uploads). */
function planFromSheetName(sheetName) {
    const n = String(sheetName).toLowerCase();
    if (/one\s*-?\s*time/.test(n)) return 'one-time';
    if (/month/.test(n)) return 'monthly';
    if (/year|annual/.test(n)) return 'yearly';
    return n.trim();
}

const usesPlanFields = () =>
    [els.bcMessage.value, els.bcMessageNoAmount.value].some((t) => /\{(amount|plan)\}/.test(t));

/** Mirrors selectRecipients() in web/lib/contacts.js. */
function getRecipients() {
    const perSheet = usesPlanFields();
    const seen = new Set();
    const recipients = [];
    for (const sheet of broadcast.contacts?.sheets ?? []) {
        if (!broadcast.selected.has(sheet.name)) continue;
        for (const contact of sheet.contacts) {
            for (const number of contact.numbers) {
                const key = perSheet ? `${sheet.name}|${number}` : number;
                if (seen.has(key)) continue;
                seen.add(key);
                recipients.push({
                    ...contact,
                    number,
                    sheet: sheet.name,
                    plan: sheet.plan ?? planFromSheetName(sheet.name),
                    amount: contact.amount ?? null,
                });
            }
        }
    }
    return recipients;
}

const formatAmount = (amount) => Number(amount).toLocaleString('en-IN');

/** Mirrors renderMessage() in web/lib/contacts.js. */
function renderMessage(template, recipient, noAmountTemplate = '') {
    const { name, firstName, plan = '', amount = null } = recipient;
    let text = String(template ?? '');
    if (amount == null) {
        text = String(noAmountTemplate ?? '').trim()
            ? String(noAmountTemplate)
            : text
                  .split('\n')
                  .filter((line) => !line.includes('{amount}'))
                  .join('\n');
    }
    return text
        .replaceAll('{fullname}', name)
        .replaceAll('{name}', firstName)
        .replaceAll('{plan}', plan)
        .replaceAll('{amount}', amount == null ? '' : formatAmount(amount));
}

function renderSheets() {
    els.bcSheets.replaceChildren();
    const data = broadcast.contacts;
    els.bcFileInfo.textContent = data
        ? `Loaded ${data.fileName} — ${new Date(data.uploadedAt).toLocaleString()}`
        : 'No spreadsheet loaded yet.';

    for (const sheet of data?.sheets ?? []) {
        const label = document.createElement('label');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = broadcast.selected.has(sheet.name);
        box.disabled = sheet.contacts.length === 0;
        box.addEventListener('change', () => {
            if (box.checked) broadcast.selected.add(sheet.name);
            else broadcast.selected.delete(sheet.name);
            renderBroadcast();
        });
        const text = sheet.error
            ? `${sheet.name} (${sheet.error})`
            : `${sheet.name} (${sheet.contacts.length})`;
        label.append(box, document.createTextNode(text));
        els.bcSheets.append(label);
    }
}

const recipientKey = (r) => `${r.sheet}|${r.number}`;

function broadcastRequest() {
    return {
        sheets: [...broadcast.selected],
        message: els.bcMessage.value,
        noAmountMessage: els.bcMessageNoAmount.value,
    };
}

/** Fetch send-log counts for the current selection (debounced while typing). */
let progressTimer = null;
function scheduleProgress(delay = 300) {
    clearTimeout(progressTimer);
    progressTimer = setTimeout(async () => {
        try {
            const { ok, ...progress } = await api('/api/broadcast/progress', {
                method: 'POST',
                body: JSON.stringify(broadcastRequest()),
            });
            broadcast.progress = progress;
            renderBroadcastView();
        } catch {
            // Progress is informational; the next event retries.
        }
    }, delay);
}

function renderProgress(n) {
    const p = broadcast.progress;
    const started = p && p.total === n && p.remaining < p.total;
    els.btnBcReset.hidden = !(p && p.startedAt);
    els.bcProgress.hidden = !started;
    if (started) {
        const parts = [`Sent ${p.sent}`];
        if (p.error) parts.push(`Failed ${p.error}`);
        if (p.notOnWhatsapp) parts.push(`Not on WhatsApp ${p.notOnWhatsapp}`);
        if (p.uncertain) parts.push(`Uncertain ${p.uncertain}`);
        parts.push(`Remaining ${p.remaining}`);
        els.bcProgress.textContent = `${parts.join(' · ')} (of ${p.total})`;
    }
    if (!n) els.btnBcSend.textContent = 'Send';
    else if (started && p.remaining === 0) els.btnBcSend.textContent = 'All sent';
    else if (started) els.btnBcSend.textContent = `Resume — send to ${p.remaining} remaining`;
    else els.btnBcSend.textContent = `Send to ${n} people`;
}

function renderBroadcast() {
    renderBroadcastView();
    scheduleProgress();
}

function renderBroadcastView() {
    const recipients = getRecipients();
    const n = recipients.length;
    els.bcCount.textContent = n ? `(${n} recipients)` : '';
    renderProgress(n);
    const statuses = broadcast.progress?.statuses ?? {};

    const template = els.bcMessage.value;
    const noAmountTemplate = els.bcMessageNoAmount.value;
    const sample = recipients.find((r) => r.amount != null) ??
        recipients[0] ?? {
            name: 'Deepti Kujur',
            firstName: 'Deepti',
            plan: 'monthly',
            amount: 100,
        };
    els.bcBubbleText.textContent = renderMessage(template, sample, noAmountTemplate);
    els.bcPreviewWho.textContent = `— ${sample.name}, ${sample.plan}, ${
        sample.amount == null ? 'no amount' : `₹${formatAmount(sample.amount)}`
    }`;
    els.bcBubbleImg.hidden = !broadcast.hasImage;

    const noAmount = recipients.filter((r) => r.amount == null);
    els.bcPreviewNoAmount.hidden = noAmount.length === 0;
    if (noAmount.length) {
        const s = noAmount[0];
        els.bcBubbleTextNoAmount.textContent = renderMessage(template, s, noAmountTemplate);
        els.bcPreviewNoAmountWho.textContent = `— ${s.name}, ${s.plan}`;
    }
    els.bcNoAmountInfo.textContent = noAmount.length
        ? `${noAmount.length} of the selected recipients have no amount in the sheet.`
        : 'Everyone selected has an amount.';

    els.bcRecipientsMeta.textContent = `— ${n}`;
    els.bcRecipientsBody.replaceChildren(
        ...recipients.map((r, i) => {
            const tr = document.createElement('tr');
            const amount = r.amount == null ? '—' : `₹${formatAmount(r.amount)}`;
            const status = SEND_STATUS_LABEL[statuses[recipientKey(r)]] ?? '';
            for (const value of [i + 1, r.sheet, r.name, r.firstName, r.plan, amount, `+${r.number}`, status]) {
                const td = document.createElement('td');
                td.textContent = String(value);
                tr.append(td);
            }
            return tr;
        }),
    );

    const skipped = (broadcast.contacts?.sheets ?? [])
        .filter((s) => broadcast.selected.has(s.name))
        .flatMap((s) => s.skipped.map((k) => `${s.name} row ${k.row}: ${k.value} — ${k.reason}`));
    els.bcSkipped.hidden = skipped.length === 0;
    els.bcSkippedMeta.textContent = `— ${skipped.length}`;
    els.bcSkippedBody.textContent = skipped.join('\n');

    // Defined in manual.js (copy-paste helper).
    window.renderManual?.(recipients, statuses);
}

function setImagePreview(hasImage) {
    broadcast.hasImage = hasImage;
    // Cache-bust so a replaced photo shows immediately.
    const src = hasImage ? `/api/broadcast/image?t=${Date.now()}` : '';
    for (const img of [els.bcImagePreview, els.bcBubbleImg]) {
        img.hidden = !hasImage;
        if (hasImage) img.src = src;
        else img.removeAttribute('src');
    }
    els.btnBcClearImage.hidden = !hasImage;
}

function readAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
        reader.readAsDataURL(file);
    });
}

function setContacts(contacts, { selectAll = false } = {}) {
    broadcast.contacts = contacts;
    if (selectAll) {
        broadcast.selected = new Set(
            (contacts?.sheets ?? []).filter((s) => s.contacts.length).map((s) => s.name),
        );
    }
    renderSheets();
    renderBroadcast();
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
    els.setMsgDelayMax.value = settings.delayBetweenMessagesMaxMs;
    els.bcMessage.value = settings.broadcastMessage ?? '';
    els.bcMessageNoAmount.value = settings.broadcastMessageNoAmount ?? '';
    renderBroadcast();
}

async function loadBroadcast() {
    const [{ contacts }, { image }] = await Promise.all([
        api('/api/contacts'),
        api('/api/broadcast/image/info'),
    ]);
    setContacts(contacts, { selectAll: true });
    setImagePreview(Boolean(image));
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
        running: status.running ?? null,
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
            state.running = event.running ?? null;
            renderStatus();
            return;
        }
        if (event.type === 'progress') {
            scheduleProgress(100);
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

onClick(els.btnStopBrowser, () => api('/api/stop-browser', { method: 'POST' }));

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
            delayBetweenMessagesMaxMs: Number(els.setMsgDelayMax.value),
        });
        await api('/api/settings', { method: 'POST', body });
        setFeedback(els.settingsFeedback, 'Settings saved.', 'success');
    },
    els.settingsFeedback,
);

els.bcExcel.addEventListener('change', async () => {
    const file = els.bcExcel.files[0];
    if (!file) return;
    try {
        setFeedback(els.bcFeedback, `Reading ${file.name}…`);
        const base64 = await readAsDataUrl(file);
        const body = JSON.stringify({ fileName: file.name, base64 });
        const { contacts } = await api('/api/contacts/upload', { method: 'POST', body });
        setContacts(contacts, { selectAll: true });
        const total = contacts.sheets.reduce((n, s) => n + s.contacts.length, 0);
        setFeedback(els.bcFeedback, `Loaded ${total} contacts.`, 'success');
    } catch (error) {
        setFeedback(els.bcFeedback, error.message, 'error');
    } finally {
        els.bcExcel.value = '';
    }
});

els.bcImage.addEventListener('change', async () => {
    const file = els.bcImage.files[0];
    if (!file) return;
    try {
        const base64 = await readAsDataUrl(file);
        const body = JSON.stringify({ fileName: file.name, mimetype: file.type, base64 });
        await api('/api/broadcast/image', { method: 'POST', body });
        setImagePreview(true);
        setFeedback(els.bcFeedback, `Photo set: ${file.name}`, 'success');
    } catch (error) {
        setFeedback(els.bcFeedback, error.message, 'error');
    } finally {
        els.bcImage.value = '';
    }
});

onClick(
    els.btnBcClearImage,
    async () => {
        await api('/api/broadcast/image', { method: 'DELETE' });
        setImagePreview(false);
    },
    els.bcFeedback,
);

els.bcMessage.addEventListener('input', renderBroadcast);
els.bcMessageNoAmount.addEventListener('input', renderBroadcast);

async function startBroadcast(dryRun) {
    const recipients = getRecipients();
    if (!recipients.length) throw new Error('Upload an Excel file and pick at least one sheet.');
    if (!dryRun) {
        const p = broadcast.progress;
        const toSend = p && p.total === recipients.length ? p.remaining : recipients.length;
        if (!toSend) throw new Error('Everyone has already been sent to. Use "Start a new broadcast" to send again.');
        const what = broadcast.hasImage ? 'the photo + personalised message' : 'the personalised message (no photo!)';
        const skipped = recipients.length - toSend;
        const note = skipped ? `\n\n${skipped} already sent (or uncertain) will be skipped.` : '';
        if (!confirm(`Send ${what} to ${toSend} people?${note}\n\nThis cannot be undone.`)) return;
    }
    const body = JSON.stringify({ ...broadcastRequest(), dryRun });
    await api('/api/actions/broadcast', { method: 'POST', body });
    setFeedback(els.bcFeedback, dryRun ? 'Dry run started — see Activity.' : 'Sending — see Activity.', 'info');
}

onClick(els.btnBcDry, () => startBroadcast(true), els.bcFeedback);
onClick(els.btnBcStop, () => api('/api/actions/stop', { method: 'POST' }), els.bcFeedback);
onClick(
    els.btnBcReset,
    async () => {
        const confirmed = confirm(
            'Start a new broadcast?\n\nThis forgets who has already been sent to, so the next Send goes to EVERYONE again. Only do this for a new message/campaign.',
        );
        if (!confirmed) return;
        await api('/api/broadcast/log', { method: 'DELETE' });
        scheduleProgress(0);
    },
    els.bcFeedback,
);
onClick(els.btnBcSend, () => startBroadcast(false), els.bcFeedback);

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
            loadBroadcast(),
        ]);
    } catch (error) {
        els.connDetail.textContent = `Could not load: ${error.message}`;
    }
}

init();
