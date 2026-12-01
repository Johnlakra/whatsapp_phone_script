'use strict';

/**
 * Manual copy-paste sending: walks through the people the broadcast has not
 * reached yet, one at a time, with buttons to copy the photo, the personalised
 * message and the number. "Sent" marks go into the same server-side send log
 * as the automatic broadcast, so the two never double-message anyone.
 *
 * Relies on globals from app.js: broadcast, els, api, renderMessage,
 * formatAmount, recipientKey, scheduleProgress, setFeedback.
 */

const mn = {
    meta: $('mn-meta'),
    empty: $('mn-empty'),
    current: $('mn-current'),
    name: $('mn-name'),
    detail: $('mn-detail'),
    warning: $('mn-warning'),
    number: $('mn-number'),
    text: $('mn-text'),
    open: $('mn-open'),
    list: $('mn-list'),
    done: $('mn-done'),
    feedback: $('mn-feedback'),
    btnCopyNumber: $('mn-copy-number'),
    btnCopyPhoto: $('mn-copy-photo'),
    btnCopyText: $('mn-copy-text'),
    btnSent: $('mn-sent'),
    btnNotWa: $('mn-not-wa'),
    btnPrev: $('mn-prev'),
    btnNext: $('mn-next'),
};

const DONE_STATUSES = new Set(['sent', 'not_on_whatsapp']);

/** Key of the person shown in the card, plus the latest lists. */
const manual = { currentKey: null, remaining: [], doneList: [], statuses: {} };

function currentRecipient() {
    return manual.remaining.find((r) => recipientKey(r) === manual.currentKey) ?? null;
}

function currentMessage(r) {
    return renderMessage(els.bcMessage.value, r, els.bcMessageNoAmount.value);
}

function describe(r) {
    const amount = r.amount == null ? 'no amount' : `₹${formatAmount(r.amount)}`;
    return `${r.sheet} · ${amount}`;
}

function listItem(r, onClick, { active = false, note = '' } = {}) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `mn-item${active ? ' active' : ''}`;
    btn.textContent = `${r.name} — +${r.number}${note}`;
    btn.addEventListener('click', onClick);
    li.append(btn);
    return li;
}

function renderCard() {
    const r = currentRecipient();
    mn.empty.hidden = Boolean(r);
    mn.current.hidden = !r;
    if (!r) return;

    const index = manual.remaining.indexOf(r);
    mn.name.textContent = r.name;
    mn.detail.textContent = `— ${describe(r)} · ${index + 1} of ${manual.remaining.length}`;
    mn.warning.hidden = manual.statuses[recipientKey(r)] !== 'sending';
    mn.number.textContent = `+${r.number}`;

    const text = currentMessage(r);
    mn.text.textContent = text;
    mn.open.href = `https://web.whatsapp.com/send?phone=${r.number}&text=${encodeURIComponent(text)}`;
    mn.btnCopyPhoto.disabled = !broadcast.hasImage;
}

function renderLists() {
    mn.list.replaceChildren(
        ...manual.remaining.map((r) =>
            listItem(r, () => { manual.currentKey = recipientKey(r); renderAll(); }, {
                active: recipientKey(r) === manual.currentKey,
                note: manual.statuses[recipientKey(r)] === 'sending' ? ' ⚠' : '',
            }),
        ),
    );
    mn.done.replaceChildren(
        ...manual.doneList.map((r) =>
            listItem(r, () => undo(r), {
                note: manual.statuses[recipientKey(r)] === 'sent' ? ' ✓' : ' (not on WhatsApp)',
            }),
        ),
    );
}

function renderAll() {
    renderCard();
    renderLists();
}

/** Called by app.js whenever recipients or send statuses change. */
window.renderManual = (recipients, statuses) => {
    manual.statuses = statuses;
    manual.remaining = recipients.filter((r) => !DONE_STATUSES.has(statuses[recipientKey(r)]));
    manual.doneList = recipients.filter((r) => DONE_STATUSES.has(statuses[recipientKey(r)]));
    mn.meta.textContent = `— ${manual.remaining.length} remaining, ${manual.doneList.length} done`;
    if (!currentRecipient()) manual.currentKey = manual.remaining[0] ? recipientKey(manual.remaining[0]) : null;
    renderAll();
};

// --- Clipboard ------------------------------------------------------------

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
    } catch {
        // Fallback for browsers that block the async clipboard API.
        const area = document.createElement('textarea');
        area.value = text;
        document.body.append(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        if (!ok) throw new Error('Could not copy — select the text and press Ctrl+C.');
    }
}

/** Browsers only accept PNG on the clipboard, so convert JPEG/WebP first. */
async function toPngBlob(blob) {
    if (blob.type === 'image/png') return blob;
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    return new Promise((resolve, reject) => {
        canvas.toBlob((png) => (png ? resolve(png) : reject(new Error('Could not convert photo.'))), 'image/png');
    });
}

async function copyPhoto() {
    if (!window.ClipboardItem) throw new Error('This browser cannot copy images — use Chrome or Edge.');
    const res = await fetch('/api/broadcast/image', { cache: 'no-store' });
    if (!res.ok) throw new Error('No photo uploaded.');
    const png = await toPngBlob(await res.blob());
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

// --- Marking ----------------------------------------------------------------

async function mark(r, status) {
    await api('/api/broadcast/mark', {
        method: 'POST',
        body: JSON.stringify({ sheet: r.sheet, number: r.number, name: r.name, amount: r.amount, status }),
    });
    // Optimistic update so the next person shows instantly; the server refresh follows.
    const next = { ...manual.statuses };
    if (status === 'undo') delete next[recipientKey(r)];
    else next[recipientKey(r)] = status;
    broadcast.progress = { ...(broadcast.progress ?? {}), statuses: next };
    scheduleProgress(0);
}

async function markCurrentAndAdvance(status) {
    const r = currentRecipient();
    if (!r) return;
    const index = manual.remaining.indexOf(r);
    const following = manual.remaining[index + 1] ?? manual.remaining[index - 1] ?? null;
    await mark(r, status);
    manual.currentKey = following ? recipientKey(following) : null;
    window.renderManual(getRecipients(), broadcast.progress.statuses);
}

async function undo(r) {
    if (!confirm(`Move ${r.name} back to "remaining"?`)) return;
    await mark(r, 'undo');
    manual.currentKey = recipientKey(r);
    window.renderManual(getRecipients(), broadcast.progress.statuses);
}

function step(delta) {
    const index = manual.remaining.indexOf(currentRecipient());
    const target = manual.remaining[index + delta];
    if (target) {
        manual.currentKey = recipientKey(target);
        renderAll();
    }
}

// --- Wiring -----------------------------------------------------------------

function onManual(button, handler, success) {
    button.addEventListener('click', async () => {
        try {
            await handler();
            if (success) setFeedback(mn.feedback, success, 'success');
        } catch (error) {
            setFeedback(mn.feedback, error.message, 'error');
        }
    });
}

onManual(mn.btnCopyNumber, () => copyText(`+${currentRecipient().number}`), 'Number copied.');
onManual(mn.btnCopyText, () => copyText(currentMessage(currentRecipient())), 'Message copied — paste it as the caption.');
onManual(mn.btnCopyPhoto, copyPhoto, 'Photo copied — paste it into the chat.');
onManual(mn.btnSent, () => markCurrentAndAdvance('sent'), 'Marked as sent.');
onManual(mn.btnNotWa, () => markCurrentAndAdvance('not_on_whatsapp'), 'Marked as not on WhatsApp.');
mn.btnPrev.addEventListener('click', () => step(-1));
mn.btnNext.addEventListener('click', () => step(1));
