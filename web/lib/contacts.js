'use strict';

const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const { normalize } = require('./numbers');

/**
 * Turns an uploaded spreadsheet (.xls, .xlsx or .csv) into a list of named
 * contacts per sheet, for the personalised broadcast.
 *
 * Columns are located by header text rather than position, because support
 * lists are hand-edited and the column order drifts between files.
 */

const CONFIG_DIR = path.resolve(__dirname, '..', '..', 'config');
const CONTACTS_FILE = path.join(CONFIG_DIR, 'contacts.json');

const HEADER_SCAN_ROWS = 15;
const NAME_HEADER = /\bname\b/i;
const NUMBER_HEADER = /mobile|phone|whats\s*app|contact|number/i;
// Weak match ("Mob No") used only when no strong header exists.
const NUMBER_HEADER_WEAK = /\bno\b\.?/i;
// Serial-number columns ("S.No", "Sr No", "Sl. No.") must never be the phone.
const SERIAL_HEADER = /^\s*(s|sr|sl|serial)\.?\s*no\.?\s*$/i;
const AMOUNT_HEADER = /amount|amt|contribution|pledge|₹|\brs\b/i;
// A single cell sometimes holds two numbers: "9575429718 / 8714633477".
const NUMBER_SEPARATOR = /[\/,;&|]|\s{2,}|\bor\b/i;

function cellText(value) {
    if (value === null || value === undefined) return '';
    // Mobile numbers are often stored as numeric cells; avoid "9.57e9".
    if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(0);
    return String(value).trim();
}

/** "NAINESH ARNOLD D'MONTY" → "Nainesh Arnold D'Monty" */
function toTitleCase(raw) {
    return String(raw)
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/(^|[\s'’.\-(])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase());
}

/**
 * First real given name: skips initials and abbreviations such as "J.",
 * "K I" or "Ch.", so "J. ANUSHA" → "Anusha". Falls back to the full name.
 */
function pickFirstName(fullName) {
    const words = fullName.split(/\s+/).filter(Boolean);
    const real = words.find(
        (w) => !w.endsWith('.') && w.replace(/[^\p{L}]/gu, '').length >= 2,
    );
    return real ?? fullName;
}

function findHeader(rows) {
    for (let r = 0; r < Math.min(rows.length, HEADER_SCAN_ROWS); r += 1) {
        const cells = rows[r].map(cellText);
        const nameCol = cells.findIndex((c) => NAME_HEADER.test(c));
        if (nameCol === -1) continue;
        const usable = (c, i) => i !== nameCol && c && !SERIAL_HEADER.test(c);
        let numberCol = cells.findIndex((c, i) => usable(c, i) && NUMBER_HEADER.test(c));
        if (numberCol === -1) {
            numberCol = cells.findIndex((c, i) => usable(c, i) && NUMBER_HEADER_WEAK.test(c));
        }
        if (numberCol === -1) continue;
        const amountCol = cells.findIndex(
            (c, i) => usable(c, i) && i !== numberCol && AMOUNT_HEADER.test(c),
        );
        return { row: r, nameCol, numberCol, amountCol };
    }
    return null;
}

/** 500, "500", "Rs. 1,500/-" → number; blank or 0 → null. */
function parseAmount(raw) {
    if (typeof raw === 'number') return raw > 0 ? raw : null;
    const match = String(raw ?? '').replace(/,/g, '').match(/\d+(\.\d+)?/);
    const value = match ? Number(match[0]) : 0;
    return value > 0 ? value : null;
}

/** Sheet name → the word used for {plan}: monthly, yearly or one-time. */
function planFromSheetName(sheetName) {
    const n = String(sheetName).toLowerCase();
    if (/one\s*-?\s*time/.test(n)) return 'one-time';
    if (/month/.test(n)) return 'monthly';
    if (/year|annual/.test(n)) return 'yearly';
    return n.trim();
}

function parseNumbers(raw) {
    const numbers = [];
    const invalid = [];
    for (const part of cellText(raw).split(NUMBER_SEPARATOR)) {
        if (!/\d/.test(part)) continue;
        const result = normalize(part);
        if (result.ok) numbers.push(result.number);
        else invalid.push(`${result.input} (${result.reason})`);
    }
    return { numbers: [...new Set(numbers)], invalid };
}

function parseSheet(name, sheet) {
    const rows = XLSX.utils.sheet_to_json(sheet, {
        header: 1,
        raw: true,
        defval: '',
        blankrows: false,
    });
    const header = findHeader(rows);
    if (!header) {
        return {
            name,
            contacts: [],
            skipped: [],
            error: 'No header row with a "Name" and a "Mobile"/"Phone" column found.',
        };
    }

    const contacts = [];
    const skipped = [];
    for (let r = header.row + 1; r < rows.length; r += 1) {
        const row = rows[r];
        const rawName = cellText(row[header.nameCol]);
        const rawNumber = cellText(row[header.numberCol]);
        if (!rawName && !rawNumber) continue;

        const excelRow = r + 1; // 1-based, as shown in Excel
        if (!rawName) {
            skipped.push({ row: excelRow, value: rawNumber, reason: 'no name' });
            continue;
        }
        const { numbers, invalid } = parseNumbers(rawNumber);
        if (!numbers.length) {
            skipped.push({
                row: excelRow,
                value: `${rawName} ${rawNumber}`.trim(),
                reason: rawNumber ? `invalid number: ${invalid.join(', ')}` : 'no number',
            });
            continue;
        }

        const fullName = toTitleCase(rawName);
        contacts.push({
            row: excelRow,
            name: fullName,
            firstName: pickFirstName(fullName),
            numbers,
            amount: header.amountCol === -1 ? null : parseAmount(row[header.amountCol]),
        });
    }
    return {
        name,
        plan: planFromSheetName(name),
        hasAmountColumn: header.amountCol !== -1,
        contacts,
        skipped,
    };
}

/** @param {Buffer} buffer */
function parseWorkbook(buffer) {
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    return {
        sheets: workbook.SheetNames.map((name) =>
            parseSheet(name, workbook.Sheets[name]),
        ),
    };
}

function saveContacts(data) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.writeFileSync(CONTACTS_FILE, `${JSON.stringify(data, null, 2)}\n`);
    return data;
}

function getContacts() {
    if (!fs.existsSync(CONTACTS_FILE)) return null;
    try {
        return JSON.parse(fs.readFileSync(CONTACTS_FILE, 'utf8'));
    } catch {
        return null;
    }
}

/** True when the message differs per plan, so each sheet entry needs its own message. */
const usesPlanFields = (...templates) =>
    templates.some((t) => /\{(amount|plan)\}/.test(String(t ?? '')));

/**
 * One recipient per phone number across the chosen sheets; the first sheet a
 * number appears in decides the name used. When the message mentions {amount}
 * or {plan}, someone on two sheets (e.g. monthly AND yearly) gets one message
 * per sheet, each with that sheet's amount.
 * @returns {Array<{number: string, name: string, firstName: string, sheet: string, plan: string, amount: number|null}>}
 */
function selectRecipients(data, sheetNames, templates = []) {
    const perSheet = usesPlanFields(...templates);
    const wanted = new Set(sheetNames);
    const seen = new Set();
    const recipients = [];
    for (const sheet of data?.sheets ?? []) {
        if (!wanted.has(sheet.name)) continue;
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
    return recipients;
}

const formatAmount = (amount) => Number(amount).toLocaleString('en-IN');

/**
 * Fill the placeholders for one recipient. People with no amount in the sheet
 * get `noAmountTemplate` when one is written; otherwise the main message with
 * every line that mentions {amount} left out, so no one sees "₹" and a blank.
 * Keep in sync with renderMessage() in web/public/app.js.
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

module.exports = {
    parseWorkbook,
    saveContacts,
    getContacts,
    selectRecipients,
    renderMessage,
    usesPlanFields,
    planFromSheetName,
    toTitleCase,
    pickFirstName,
};
