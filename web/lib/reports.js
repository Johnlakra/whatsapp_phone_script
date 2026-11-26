'use strict';

const fs = require('fs');
const path = require('path');
const { ROOT } = require('./store');

/**
 * Read-only view of the report files the actions write, so the UI can show past
 * results instead of the user opening raw JSON.
 */

const REPORTS = Object.freeze([
    {
        id: 'membership',
        file: 'membership_check_report.json',
        label: 'Membership check',
        kind: 'json',
    },
    {
        id: 'add',
        file: 'discipleship_add_results.json',
        label: 'Add-to-group results',
        kind: 'json',
    },
    {
        id: 'invite',
        file: 'invite_send_results.json',
        label: 'Invite-link results',
        kind: 'json',
    },
    {
        id: 'broadcast',
        file: 'broadcast_results.json',
        label: 'Personalised broadcast results',
        kind: 'json',
    },
    {
        id: 'missing',
        file: 'missing_members.txt',
        label: 'Missing members list',
        kind: 'text',
    },
]);

function readOne({ id, file, label, kind }) {
    const fullPath = path.join(ROOT, file);
    if (!fs.existsSync(fullPath)) {
        return { id, file, label, kind, exists: false };
    }

    const { mtime } = fs.statSync(fullPath);
    const base = {
        id,
        file,
        label,
        kind,
        exists: true,
        updatedAt: mtime.toISOString(),
    };
    const raw = fs.readFileSync(fullPath, 'utf8');

    if (kind === 'text') {
        return { ...base, text: raw };
    }

    try {
        return { ...base, data: JSON.parse(raw) };
    } catch (error) {
        return { ...base, error: `Could not parse: ${error.message}` };
    }
}

function getAll() {
    return REPORTS.map(readOne);
}

module.exports = { getAll, REPORTS };
