const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

// Phone numbers from your Excel file
const phoneNumbers = [
    "919594582873", "919004617285", "919619991540", "919930738218",
    "919867151686", "919619331275", "919594495530", "919769136880",
    "918291495040", "918149996487", "918412869431", "918928786482",
    "919910276055", "919500199718", "917550997488", "919679255869",
    "917303429870", "917303483384", "919820869472", "919773703257",
    "918882676822", "919810920788", "919650914156", "919676025904",
    "919910303256", "918368536342", "919599924298", "919944013683",
    "918940443546", "917339496905", "919750558020", "919915823520",
    "919876395998", "919971160321", "919717394369", "918412868375",
    "919654224772", "918186006661", "918978444477", "919502250412",
    "919347451454", "919654224772", "919503101997", "917772889637",
    "918640071863", "917303839227", "917249780198", "916261835088",
    "917756895072", "917756895072", "917397870488", "917397870488",
    "919863299198", "919730783897", "918530014142", "919833611386",
    "918080823464", "918722545819", "918806602960", "919036149088",
    "918220212307", "916369075653", "917772062818", "919503317380",
    "917598395169", "918446653306"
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
    
    const GROUP_ID = '120363422493883845@g.us';
    
    let successCount = 0;
    let failCount = 0;
    const results = [];
    
    console.log(`Starting to add ${phoneNumbers.length} members to group...\n`);
    
    try {
        // Get the group chat
        const chat = await client.getChatById(GROUP_ID);
        
        if (!chat.isGroup) {
            console.log('❌ Error: This is not a group chat!');
            process.exit(1);
        }
        
        console.log(`✅ Found group: ${chat.name || 'Melody of the Heart'}\n`);
        
        // Add participants one by one
        for (let i = 0; i < phoneNumbers.length; i++) {
            const number = phoneNumbers[i] + '@c.us';
            
            try {
                // Use addParticipants method (correct method name)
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
                
                // Wait 3 seconds between each addition to avoid spam detection
                if (i < phoneNumbers.length - 1) {
                    await new Promise(resolve => setTimeout(resolve, 3000));
                }
            } catch (error) {
                failCount++;
                console.log(`✗ [${i + 1}/${phoneNumbers.length}] Error adding +${phoneNumbers[i]}: ${error.message}`);
                results.push({ number: phoneNumbers[i], error: error.message });
            }
        }
        
        console.log('\n' + '='.repeat(60));
        console.log(`SUMMARY:`);
        console.log(`✓ Successfully added/invited: ${successCount}`);
        console.log(`✗ Failed to add: ${failCount}`);
        console.log('='.repeat(60));
        
        // Save detailed results to file
        const fs = require('fs');
        fs.writeFileSync('addition_results.json', JSON.stringify(results, null, 2));
        console.log('\n📄 Detailed results saved to: addition_results.json');
        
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
