'use strict';

/**
 * Recipient selection and message rendering, ported unchanged from the
 * original tool (web/lib/contacts.js) so the queue and the text match exactly.
 */

const usesPlanFields = (...templates) =>
    templates.some((t) => /\{(amount|plan)\}/.test(String(t ?? '')));

function planFromSheetName(name) {
    return String(name ?? '').trim().toLowerCase().replace(/\s+/g, '-');
}

/**
 * One recipient per phone number across the chosen sheets. When the message
 * mentions {amount} or {plan}, someone on two sheets gets one message per sheet.
 */
function selectRecipients(data, sheetNames, templates = []) {
    const perSheet = usesPlanFields(...templates);
    const wanted = sheetNames ? new Set(sheetNames) : null;
    const seen = new Set();
    const recipients = [];
    for (const sheet of data?.sheets ?? []) {
        if (wanted && !wanted.has(sheet.name)) continue;
        for (const contact of sheet.contacts) {
            for (const number of contact.numbers) {
                const key = perSheet ? `${sheet.name}|${number}` : number;
                if (seen.has(key)) continue;
                seen.add(key);
                recipients.push({
                    number,
                    name: contact.name,
                    firstName: contact.firstName,
                    sheet: sheet.name,
                    plan: sheet.plan ?? planFromSheetName(sheet.name),
                    amount: contact.amount ?? null,
                });
            }
        }
    }
    return { recipients, perSheet };
}

const formatAmount = (amount) => Number(amount).toLocaleString('en-IN');

/**
 * People with no amount get `noAmountTemplate` when one exists; otherwise the
 * main message with every {amount} line removed.
 */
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

/**
 * Letters and digits only, lower-cased. WhatsApp shows emojis as images and
 * bold and italic text without their markers, so this is what survives in the
 * chat's visible text — used to recognise a message already in the chat.
 */
function fingerprint(text) {
    return String(text ?? '')
        .replace(/[*_~]/g, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '');
}

module.exports = {
    usesPlanFields,
    selectRecipients,
    renderMessage,
    formatAmount,
    fingerprint,
};
