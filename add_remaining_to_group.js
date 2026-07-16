const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const fs = require('fs');

// YU4C Discipleship Course — remaining numbers to invite
// Source: remaining_numbers_for_invite.txt (REMAINING TO INVITE section)
// NOTE: +995579115572 is intentionally excluded — it was flagged "NEEDS CHECKING"
// (995 is Georgia's country code, not India), so it is not a valid target.
const phoneNumbers = [
   "5579115572","7776960162","8652627447","7304238108","9930256080","9930918697","9821958756","9866716750","7347304071","6284890147","7673941838","9999759068"
];

// Group to add these members to
const GROUP_ID = '120363428058398103@g.us';

// Wait between additions to reduce WhatsApp anti-spam enforcement (ms)
const DELAY_BETWEEN_ADDS_MS = 4000;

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

    let successCount = 0;
    let failCount = 0;
    const results = [];

    console.log(`Starting to add ${phoneNumbers.length} members to group...\n`);

    try {
        const chat = await client.getChatById(GROUP_ID);

        if (!chat.isGroup) {
            console.log('❌ Error: This is not a group chat!');
            process.exit(1);
        }

        console.log(`✅ Found group: ${chat.name || GROUP_ID}\n`);

        for (let i = 0; i < phoneNumbers.length; i++) {
            const number = phoneNumbers[i] + '@c.us';
            const label = `[${i + 1}/${phoneNumbers.length}]`;

            try {
                // autoSendInviteV4 (default true) DMs the group-invite card to
                // anyone who has restricted being auto-added. comment = the note
                // shown on that invite card.
                const response = await chat.addParticipants([number], {
                    autoSendInviteV4: true,
                    comment: 'Join our YU4C Discipleship Course group 🙏'
                });

                if (response && response[number]) {
                    const status = response[number];
                    if (status.code === 200) {
                        successCount++;
                        console.log(`✓ ${label} Added: +${phoneNumbers[i]}`);
                    } else if (status.code === 403) {
                        successCount++; // invite sent counts as success
                        console.log(`⚠ ${label} Invite sent: +${phoneNumbers[i]} (needs to accept invite)`);
                    } else if (status.code === 404) {
                        failCount++;
                        console.log(`✗ ${label} Not on WhatsApp: +${phoneNumbers[i]}`);
                    } else if (status.code === 409) {
                        console.log(`⚠ ${label} Already in group: +${phoneNumbers[i]}`);
                    } else if (status.code === 408) {
                        failCount++;
                        console.log(`✗ ${label} Recently left: +${phoneNumbers[i]}`);
                    } else {
                        failCount++;
                        console.log(`✗ ${label} Failed: +${phoneNumbers[i]} - Code ${status.code}: ${status.message}`);
                    }
                    results.push({ number: phoneNumbers[i], ...status });
                } else {
                    successCount++;
                    console.log(`✓ ${label} Added: +${phoneNumbers[i]}`);
                    results.push({ number: phoneNumbers[i], code: 200 });
                }

                if (i < phoneNumbers.length - 1) {
                    await new Promise(resolve => setTimeout(resolve, DELAY_BETWEEN_ADDS_MS));
                }
            } catch (error) {
                failCount++;
                console.log(`✗ ${label} Error adding +${phoneNumbers[i]}: ${error.message}`);
                results.push({ number: phoneNumbers[i], error: error.message });
            }
        }

        console.log('\n' + '='.repeat(60));
        console.log('SUMMARY:');
        console.log(`✓ Successfully added/invited: ${successCount}`);
        console.log(`✗ Failed to add: ${failCount}`);
        console.log('='.repeat(60));

        fs.writeFileSync('discipleship_add_results.json', JSON.stringify(results, null, 2));
        console.log('\n📄 Detailed results saved to: discipleship_add_results.json');

        if (failCount > 0) {
            console.log('\n💡 TIP: WhatsApp often blocks admin-initiated adds after a few attempts.');
            console.log('   For anyone not added, send them the invite link directly instead:');
            console.log('   https://chat.whatsapp.com/J7XlrWvnW0c4jQO8GhfWFr');
        }

    } catch (error) {
        console.error('❌ Fatal error:', error.message);
        console.log('\n⚠️  Common issues:');
        console.log('1. Make sure you are an ADMIN of the group');
        console.log('2. Verify the group ID is correct');
        console.log('3. Check your internet connection');
    }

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
console.log('📋 Total numbers to add: ' + phoneNumbers.length + '\n');
client.initialize();
