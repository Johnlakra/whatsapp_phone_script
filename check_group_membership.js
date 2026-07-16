const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const fs = require('fs');

// Numbers to check against the group. Indian numbers carry the 91 country code.
// 995579115572 is a Georgia (+995) number — kept as-is (flagged, not stripped).
const allRegisteredNumbers = [
    "919953429551", "918368536342", "919321598843", "995579115572",
    "919910303256", "917776960162", "917717521152", "917973985032",
    "919136026567", "918433563461", "918722545819", "916900266705",
    "918454080836", "918286410989", "919205509773", "917838829250",
    "919769940370", "918828106731", "919289906059", "918898103609",
    "917304233439", "919594470118", "917738384152", "919702938332",
    "918652627447", "917718092913", "918879681988", "917304238108",
    "919930256080", "919702506392", "919930918697", "918689858098",
    "918879781968", "919821958756", "916283706023", "919321442482",
    "919915823520", "919965994242", "919750558020", "919866716750",
    "917339496905", "916364704777", "919619971290", "918806473662",
    "919465504459", "917347304071", "916284890147", "917814164196",
    "917626973915", "919876395998", "917673941838", "918360138432",
    "919999759068", "916300995571",
    // New entries added
    "919284090955", "918551965846", "918448719285", "918826865829",
    "917303429870", "917347568618", "916284471705"
];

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
    console.log('🔍 Checking group membership...\n');
    
    const GROUP_ID = '120363428058398103@g.us';
    
    try {
        // Get the group chat
        const chat = await client.getChatById(GROUP_ID);
        
        if (!chat.isGroup) {
            console.log('❌ Error: This is not a group chat!');
            process.exit(1);
        }
        
        console.log(`✅ Group: ${chat.name || 'YU4C Discipleship Course'}`);
        console.log(`📊 Total participants in group: ${chat.participants.length}\n`);
        
        // Get all participant numbers (remove @c.us and @lid suffixes)
        const groupMembers = chat.participants.map(p => {
            const id = p.id._serialized || p.id.user;
            // Extract just the number part
            return id.split('@')[0].replace(/\D/g, '');
        });
        
        console.log('='.repeat(80));
        console.log('📋 MEMBERSHIP CHECK RESULTS');
        console.log('='.repeat(80));
        
        const inGroup = [];
        const notInGroup = [];
        
        // Check each registered number
        for (const regNum of allRegisteredNumbers) {
            const cleanRegNum = regNum.replace(/\D/g, '');
            
            // Check if this number is in the group
            const found = groupMembers.some(memberNum => {
                return memberNum === cleanRegNum || 
                       memberNum.endsWith(cleanRegNum) ||
                       cleanRegNum.endsWith(memberNum);
            });
            
            if (found) {
                inGroup.push(regNum);
            } else {
                notInGroup.push(regNum);
            }
        }
        
        console.log(`\n✅ IN GROUP: ${inGroup.length} people`);
        console.log(`❌ NOT IN GROUP: ${notInGroup.length} people`);
        console.log(`📊 Total registered: ${allRegisteredNumbers.length} people\n`);
        
        console.log('='.repeat(80));
        console.log('❌ PEOPLE NOT IN GROUP (Need to add):');
        console.log('='.repeat(80));
        
        if (notInGroup.length === 0) {
            console.log('\n🎉 EVERYONE IS IN THE GROUP! 🎉\n');
        } else {
            notInGroup.forEach((num, idx) => {
                console.log(`${idx + 1}. +${num}`);
            });
        }
        
        console.log('\n' + '='.repeat(80));

        // Save detailed report
        const report = {
            timestamp: new Date().toISOString(),
            groupName: chat.name || 'YU4C Discipleship Course',
            totalParticipants: chat.participants.length,
            totalRegistered: allRegisteredNumbers.length,
            inGroup: inGroup.length,
            notInGroup: notInGroup.length,
            membersInGroup: inGroup.map(n => '+' + n),
            membersNotInGroup: notInGroup.map(n => '+' + n)
        };
        
        fs.writeFileSync('membership_check_report.json', JSON.stringify(report, null, 2));
        console.log('\n📄 Detailed report saved to: membership_check_report.json');
        
        // Save simple text list of missing members
        if (notInGroup.length > 0) {
            let textReport = `MEMBERS NOT IN GROUP (${notInGroup.length} people)\n`;
            textReport += '='.repeat(60) + '\n\n';
            notInGroup.forEach((num, idx) => {
                textReport += `${idx + 1}. +${num}\n`;
            });
            textReport += '\n' + '='.repeat(60) + '\n';
            textReport += `\nGroup Link to send them:\n`;
            textReport += `https://chat.whatsapp.com/J7XlrWvnW0c4jQO8GhfWFr\n`;
            
            fs.writeFileSync('missing_members.txt', textReport);
            console.log('📄 Missing members list saved to: missing_members.txt');
        }
        
        console.log('\n✅ Membership check complete!');
        
        // Show summary
        console.log('\n' + '='.repeat(80));
        console.log('📊 SUMMARY:');
        console.log('='.repeat(80));
        console.log(`Total Registered:        ${allRegisteredNumbers.length} people`);
        console.log(`Currently in Group:      ${inGroup.length} people`);
        console.log(`Still Missing:           ${notInGroup.length} people`);
        console.log(`Success Rate:            ${Math.round((inGroup.length / allRegisteredNumbers.length) * 100)}%`);
        console.log('='.repeat(80));
        
    } catch (error) {
        console.error('❌ Error:', error && error.message);
        console.error('❌ Full error:', error);
        if (error && error.stack) console.error(error.stack);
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

console.log('🚀 Starting Membership Check...');
console.log(`📋 Checking ${allRegisteredNumbers.length} registered participants\n`);
client.initialize();
