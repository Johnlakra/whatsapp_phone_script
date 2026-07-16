const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const fs = require('fs');

// Sends the group INVITE LINK as a normal WhatsApp message (a DM), instead of
// admin-adding people. This works even when someone has "who can add me to
// groups" restricted, because it is a message — not a group add. They tap the
// link to join themselves. Requires only that you can message them (i.e. they
// have not blocked you) and that the number is on WhatsApp.

const INVITE_LINK = 'https://chat.whatsapp.com/J7XlrWvnW0c4jQO8GhfWFr';

const MESSAGE = [
    'Hi! 🙏 You are invited to join the YU4C Discipleship Course WhatsApp group.',
    '',
    'Tap the link below to join:',
    INVITE_LINK
].join('\n');

// This script targets ONLY the people the add run failed on. It reads the add
// script's output and picks out everyone who is not already handled.
const RESULTS_FILE = 'discipleship_add_results.json';

// addParticipants result codes that mean the person is already handled — skip.
const ADDED_CODE = 200;            // added to the group
const INVITE_ONLY_CODE = 403;      // group-invite card was sent by the add run
const NOT_ON_WHATSAPP_CODE = 404;  // number is not on WhatsApp
const ALREADY_MEMBER_CODE = 409;   // already in the group

// Used only when RESULTS_FILE is missing: the numbers that still need the invite
// (the add run's failures). Already-invited / already-member numbers are excluded.
const FALLBACK_NUMBERS = [
    "919594470118", "917738384152", "919702938332", "918652627447",
    "917718092913", "918879681988", "917304238108", "919930256080",
    "919702506392", "919930918697", "918689858098", "918879781968",
    "919821958756", "919321442482", "919915823520", "919866716750",
    "917347304071", "916284890147", "917673941838", "919999759068",
    "916300995571"
];

// A person still needs the invite link (a DM) if the add did NOT succeed and no
// invite card was already delivered.
function needsInvite(row) {
    if (!row || !row.number) return false;
    if (row.error) return true;
    switch (row.code) {
        case ADDED_CODE:
        case NOT_ON_WHATSAPP_CODE:
        case ALREADY_MEMBER_CODE:
            return false;
        case INVITE_ONLY_CODE:
            // Only DM if the invite card could NOT be auto-sent.
            return row.isInviteV4Sent !== true;
        default:
            return true; // 400 / 408 / unknown → still needs the link
    }
}

function loadFailedNumbers() {
    if (!fs.existsSync(RESULTS_FILE)) {
        console.log(`ℹ️  ${RESULTS_FILE} not found — using fallback list.\n`);
        return FALLBACK_NUMBERS;
    }
    try {
        const rows = JSON.parse(fs.readFileSync(RESULTS_FILE, 'utf8'));
        if (!Array.isArray(rows)) throw new Error('results file is not an array');
        const failed = [...new Set(rows.filter(needsInvite).map(r => r.number))];
        console.log(`ℹ️  Selected ${failed.length} failed number(s) from ${RESULTS_FILE}.\n`);
        return failed.length ? failed : FALLBACK_NUMBERS;
    } catch (err) {
        console.warn(`⚠️  Could not read ${RESULTS_FILE} (${err.message}) — using fallback list.\n`);
        return FALLBACK_NUMBERS;
    }
}

const phoneNumbers = loadFailedNumbers();

// Delay between messages (ms). Keep it modest — mass-DMing non-contacts can trip
// WhatsApp's spam detection just like bulk adds can.
const DELAY_BETWEEN_MESSAGES_MS = 6000;

const client = new Client({
    authStrategy: new LocalAuth(),
    puppeteer: {
        headless: false,
        args: ['--no-sandbox']
    }
});

client.on('qr', (qr) => {
    console.log('\n📱 Scan this QR code with your WhatsApp mobile app:\n');
    qrcode.generate(qr, { small: true });
});

client.on('ready', async () => {
    console.log('✅ WhatsApp Client is ready!\n');

    let sentCount = 0;
    let failCount = 0;
    const results = [];

    console.log(`✉️  Sending invite link to ${phoneNumbers.length} people...\n`);

    for (let i = 0; i < phoneNumbers.length; i++) {
        const raw = phoneNumbers[i];
        const label = `[${i + 1}/${phoneNumbers.length}]`;

        try {
            // Confirm the number is registered on WhatsApp before messaging.
            const numberId = await client.getNumberId(raw);

            if (!numberId) {
                failCount++;
                console.log(`✗ ${label} Not on WhatsApp: +${raw}`);
                results.push({ number: raw, status: 'not_on_whatsapp' });
            } else {
                await client.sendMessage(numberId._serialized, MESSAGE);
                sentCount++;
                console.log(`✓ ${label} Invite sent: +${raw}`);
                results.push({ number: raw, status: 'sent' });
            }
        } catch (error) {
            failCount++;
            console.log(`✗ ${label} Error for +${raw}: ${error.message}`);
            results.push({ number: raw, status: 'error', message: error.message });
        }

        if (i < phoneNumbers.length - 1) {
            await new Promise(resolve => setTimeout(resolve, DELAY_BETWEEN_MESSAGES_MS));
        }
    }

    console.log('\n' + '='.repeat(60));
    console.log('SUMMARY:');
    console.log(`✓ Invite link sent: ${sentCount}`);
    console.log(`✗ Could not send:   ${failCount}`);
    console.log('='.repeat(60));

    fs.writeFileSync('invite_send_results.json', JSON.stringify(results, null, 2));
    console.log('\n📄 Detailed results saved to: invite_send_results.json');

    console.log('\nClosing in 5 seconds...');
    setTimeout(() => process.exit(0), 5000);
});

client.on('authenticated', () => {
    console.log('✅ Authentication successful!');
});

client.on('auth_failure', () => {
    console.error('❌ Authentication failed');
});

console.log('🚀 Initializing WhatsApp Client...');
console.log('✉️  This script sends the group invite LINK as a message (no admin add).');
console.log('📋 Total people to message: ' + phoneNumbers.length + '\n');
client.initialize();
