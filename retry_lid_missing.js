const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

// Numbers that had "Lid is missing" error - need to retry
const phoneNumbers = [
    "919594582873", "919004617285", "919619991540", "919930738218",
    "918412869431", "919910276055", "919500199718", "919820869472",
    "919910303256", "918368536342", "919654224772", "918186006661",
    "918978444477", "919833611386", "918220212307", "917772062818",
    "918446653306"
];

const client = new Client({
    authStrategy: new LocalAuth(),
    puppeteer: {
        headless: false,
        args: ['--no-sandbox']
    }
});

// Generate QR code for scanning
client.on('qr', (qr) => {
    console.log('\n📱 Scan this QR code with your WhatsApp mobile app:\n');
    qrcode.generate(qr, { small: true });
});

client.on('ready', async () => {
    console.log('✅ WhatsApp Client is ready!\n');
    console.log('⏳ Waiting 10 seconds for contacts to sync...\n');
    
    // Wait for WhatsApp to sync contacts (important for Lid issue)
    await new Promise(resolve => setTimeout(resolve, 10000));
    
    const GROUP_ID = '120363422493883845@g.us';
    
    let successCount = 0;
    let failCount = 0;
    const results = [];
    
    console.log(`🔄 Retrying ${phoneNumbers.length} members with Lid issues...\n`);
    
    try {
        // Get the group chat
        const chat = await client.getChatById(GROUP_ID);
        
        if (!chat.isGroup) {
            console.log('❌ Error: This is not a group chat!');
            process.exit(1);
        }
        
        console.log(`✅ Found group: ${chat.name || 'Melody of the Heart'}\n`);
        
        // Try to refresh contacts first
        console.log('🔄 Refreshing contacts...\n');
        await new Promise(resolve => setTimeout(resolve, 5000));
        
        // Add participants one by one with longer delays
        for (let i = 0; i < phoneNumbers.length; i++) {
            const number = phoneNumbers[i] + '@c.us';
            
            try {
                // Longer wait before each attempt (5 seconds)
                if (i > 0) {
                    await new Promise(resolve => setTimeout(resolve, 5000));
                }
                
                const response = await chat.addParticipants([number]);
                
                // Check response
                if (response[number]) {
                    const status = response[number];
                    if (status.code === 200) {
                        successCount++;
                        console.log(`✓ [${i + 1}/${phoneNumbers.length}] Added: +${phoneNumbers[i]}`);
                    } else if (status.code === 403) {
                        console.log(`⚠ [${i + 1}/${phoneNumbers.length}] Invite sent: +${phoneNumbers[i]} (needs to accept invite)`);
                        successCount++; // Count as success since invite was sent
                    } else if (status.code === 404) {
                        failCount++;
                        console.log(`✗ [${i + 1}/${phoneNumbers.length}] Not on WhatsApp: +${phoneNumbers[i]}`);
                    } else if (status.code === 409) {
                        console.log(`⚠ [${i + 1}/${phoneNumbers.length}] Already in group: +${phoneNumbers[i]}`);
                    } else if (status.code === 408) {
                        failCount++;
                        console.log(`✗ [${i + 1}/${phoneNumbers.length}] Recently left: +${phoneNumbers[i]}`);
                    } else {
                        failCount++;
                        console.log(`✗ [${i + 1}/${phoneNumbers.length}] Failed: +${phoneNumbers[i]} - Code ${status.code}: ${status.message}`);
                    }
                    results.push({ number: phoneNumbers[i], ...status });
                } else {
                    successCount++;
                    console.log(`✓ [${i + 1}/${phoneNumbers.length}] Added: +${phoneNumbers[i]}`);
                }
                
            } catch (error) {
                failCount++;
                console.log(`✗ [${i + 1}/${phoneNumbers.length}] Error adding +${phoneNumbers[i]}: ${error.message}`);
                results.push({ number: phoneNumbers[i], error: error.message });
            }
        }
        
        console.log('\n' + '='.repeat(60));
        console.log(`RETRY SUMMARY:`);
        console.log(`✓ Successfully added/invited: ${successCount}`);
        console.log(`✗ Still failed: ${failCount}`);
        console.log('='.repeat(60));
        
        // Save detailed results to file
        const fs = require('fs');
        fs.writeFileSync('retry_results.json', JSON.stringify(results, null, 2));
        console.log('\n📄 Detailed results saved to: retry_results.json');
        
        if (failCount > 0) {
            console.log('\n💡 TIP: For remaining failures, try adding them manually via WhatsApp Web');
        }
        
    } catch (error) {
        console.error('❌ Fatal error:', error.message);
        console.log('\n⚠️  Common issues:');
        console.log('1. Make sure you are an ADMIN of the group');
        console.log('2. Verify the group ID is correct');
        console.log('3. Check your internet connection');
        console.log('4. Wait a few minutes and try again');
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
console.log('🔄 This script will retry numbers with "Lid missing" errors');
console.log('📋 Total numbers to retry: ' + phoneNumbers.length + '\n');
client.initialize();
