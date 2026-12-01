'use strict';

const fs = require('fs');
const path = require('path');
const { parseList } = require('./numbers');

/**
 * JSON-file persistence for the editable settings and phone-number list that
 * used to live as hardcoded constants inside each script.
 */

const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG_DIR = path.join(ROOT, 'config');
const SETTINGS_FILE = path.join(CONFIG_DIR, 'settings.json');
const NUMBERS_FILE = path.join(CONFIG_DIR, 'numbers.json');

const DEFAULT_SETTINGS = Object.freeze({
    groupId: '120363428058398103@g.us',
    inviteLink: 'https://chat.whatsapp.com/J7XlrWvnW0c4jQO8GhfWFr',
    inviteMessage: [
        'Hi! 🙏 You are invited to join the YU4C Discipleship Course WhatsApp group.',
        '',
        'Tap the link below to join:',
    ].join('\n'),
    // Delays between WhatsApp operations. Bulk adds/DMs trip anti-spam
    // enforcement if fired back-to-back.
    delayBetweenAddsMs: 4000,
    // DMs wait a random time between these two values so the gaps don't
    // look machine-regular.
    delayBetweenMessagesMs: 20000,
    delayBetweenMessagesMaxMs: 45000,
    // Personalised broadcast caption. {name} = first name, {fullname} = full
    // name, {plan} = monthly/yearly/one-time, {amount} = pledged amount.
    broadcastMessage: 'Dear {name},\n\nThank you for your support! 🙏',
    // Sent instead to people with no amount in the sheet. Empty = main message
    // with its {amount} lines left out.
    broadcastMessageNoAmount: '',
});

const IMAGE_META_FILE = path.join(CONFIG_DIR, 'broadcast-image.json');
const IMAGE_TYPES = Object.freeze({
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
});
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/** Seeded from the list in check_group_membership.js on first run. */
const SEED_NUMBERS = Object.freeze([
    '919953429551', '918368536342', '919321598843', '995579115572',
    '919910303256', '917776960162', '917717521152', '917973985032',
    '919136026567', '918433563461', '918722545819', '916900266705',
    '918454080836', '918286410989', '919205509773', '917838829250',
    '919769940370', '918828106731', '919289906059', '918898103609',
    '917304233439', '919594470118', '917738384152', '919702938332',
    '918652627447', '917718092913', '918879681988', '917304238108',
    '919930256080', '919702506392', '919930918697', '918689858098',
    '918879781968', '919821958756', '916283706023', '919321442482',
    '919915823520', '919965994242', '919750558020', '919866716750',
    '917339496905', '916364704777', '919619971290', '918806473662',
    '919465504459', '917347304071', '916284890147', '917814164196',
    '917626973915', '919876395998', '917673941838', '918360138432',
    '919999759068', '916300995571', '919284090955', '918551965846',
    '918448719285', '918826865829', '917303429870', '917347568618',
    '916284471705',
]);

function readJsonFile(file) {
    if (!fs.existsSync(file)) return null;
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        throw new Error(
            `${path.basename(file)} is not valid JSON: ${error.message}`,
        );
    }
}

function writeJsonFile(file, data) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

function getSettings() {
    const stored = readJsonFile(SETTINGS_FILE) ?? {};
    return { ...DEFAULT_SETTINGS, ...stored };
}

/**
 * @param {Partial<typeof DEFAULT_SETTINGS>} patch
 * @returns {typeof DEFAULT_SETTINGS}
 */
function saveSettings(patch) {
    const next = { ...getSettings(), ...patch };

    if (!/^\d+@g\.us$/.test(next.groupId)) {
        throw new Error('groupId must look like "1203630000000000000@g.us"');
    }
    if (!/^https:\/\/chat\.whatsapp\.com\/\S+$/.test(next.inviteLink)) {
        throw new Error(
            'inviteLink must be a https://chat.whatsapp.com/... URL',
        );
    }

    const minDelay = Number(next.delayBetweenMessagesMs);
    const maxDelay = Number(next.delayBetweenMessagesMaxMs);
    if (!Number.isFinite(minDelay) || minDelay < 0
        || !Number.isFinite(maxDelay) || maxDelay < 0) {
        throw new Error('DM delays must be non-negative numbers.');
    }
    if (maxDelay < minDelay) {
        throw new Error('Max DM delay must be greater than or equal to the min delay.');
    }

    writeJsonFile(SETTINGS_FILE, next);
    return next;
}

/** @returns {string[]} */
function getNumbers() {
    const stored = readJsonFile(NUMBERS_FILE);
    if (!stored) {
        saveNumbers([...SEED_NUMBERS]);
        return [...SEED_NUMBERS];
    }
    return Array.isArray(stored.numbers) ? stored.numbers : [];
}

/**
 * @param {string[]} numbers already-normalised numbers
 * @returns {string[]}
 */
function saveNumbers(numbers) {
    writeJsonFile(NUMBERS_FILE, {
        numbers,
        updatedAt: new Date().toISOString(),
    });
    return numbers;
}

/**
 * Normalise and persist free-form pasted text.
 * @param {string} text
 */
function saveNumbersFromText(text) {
    const parsed = parseList(text);
    saveNumbers(parsed.numbers);
    return parsed;
}

/** @returns {{fileName: string, mimetype: string, path: string, updatedAt: string}|null} */
function getBroadcastImage() {
    const meta = readJsonFile(IMAGE_META_FILE);
    if (!meta?.file) return null;
    const fullPath = path.join(CONFIG_DIR, meta.file);
    if (!fs.existsSync(fullPath)) return null;
    return { ...meta, path: fullPath };
}

/**
 * Persist the single image attached to every broadcast message.
 * @param {{fileName: string, mimetype: string, base64: string}} upload
 */
function saveBroadcastImage({ fileName, mimetype, base64 }) {
    const ext = IMAGE_TYPES[mimetype];
    if (!ext) throw new Error('Image must be a JPEG, PNG or WebP file.');
    const data = Buffer.from(String(base64 ?? ''), 'base64');
    if (!data.length) throw new Error('Image is empty.');
    if (data.length > MAX_IMAGE_BYTES) throw new Error('Image is larger than 15 MB.');

    const previous = getBroadcastImage();
    if (previous) fs.rmSync(previous.path, { force: true });

    const file = `broadcast-image.${ext}`;
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.writeFileSync(path.join(CONFIG_DIR, file), data);
    const meta = {
        fileName: String(fileName || file),
        mimetype,
        file,
        updatedAt: new Date().toISOString(),
    };
    writeJsonFile(IMAGE_META_FILE, meta);
    return { ...meta, path: path.join(CONFIG_DIR, file) };
}

function clearBroadcastImage() {
    const current = getBroadcastImage();
    if (current) fs.rmSync(current.path, { force: true });
    fs.rmSync(IMAGE_META_FILE, { force: true });
}

module.exports = {
    getBroadcastImage,
    saveBroadcastImage,
    clearBroadcastImage,
    getSettings,
    saveSettings,
    getNumbers,
    saveNumbers,
    saveNumbersFromText,
    DEFAULT_SETTINGS,
    ROOT,
};
