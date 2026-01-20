const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const fs = require('fs');

// All 66 phone numbers from your Excel file
const allRegisteredNumbers = [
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

client.on('qr', (qr) => {
    console.log('\n📱 Scan this QR code with your WhatsApp mobile app:\n');
    qrcode.generate(qr, { small: true });
});

client.on('ready', async () => {
    console.log('✅ WhatsApp Client is ready!\n');
    console.log('🔍 Checking group membership...\n');
    
    const GROUP_ID = '120363422493883845@g.us';
    
    try {
        // Get the group chat
        const chat = await client.getChatById(GROUP_ID);
        
        if (!chat.isGroup) {
            console.log('❌ Error: This is not a group chat!');
            process.exit(1);
        }
        
        console.log(`✅ Group: ${chat.name || 'Melody of the Heart'}`);
        console.log(`📊 Total participants in group: ${chat.participants.length}\n`);
        
        // Get all participant numbers (remove @c.us and @lid suffixes)
        const groupMembers = chat.participants.map(p => {
            const id = p.id._serialized || p.id.user;
            // Extract just the number part
            return id.split('@')[0].replace(/\D/g, '');
        });
        
        console.log('='*80);
        console.log('📋 MEMBERSHIP CHECK RESULTS');
        console.log('='*80);
        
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
        
        console.log('='*80);
        console.log('❌ PEOPLE NOT IN GROUP (Need to add):');
        console.log('='*80);
        
        if (notInGroup.length === 0) {
            console.log('\n🎉 EVERYONE IS IN THE GROUP! 🎉\n');
        } else {
            notInGroup.forEach((num, idx) => {
                console.log(`${idx + 1}. +${num}`);
            });
        }
        
        console.log('\n' + '='*80);
        
        // Save detailed report
        const report = {
            timestamp: new Date().toISOString(),
            groupName: chat.name || 'Melody of the Heart',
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
            textReport += '='*60 + '\n\n';
            notInGroup.forEach((num, idx) => {
                textReport += `${idx + 1}. +${num}\n`;
            });
            textReport += '\n' + '='*60 + '\n';
            textReport += `\nGroup Link to send them:\n`;
            textReport += `https://chat.whatsapp.com/HZES9ZSFuFOCwJno41TJ4n\n`;
            
            fs.writeFileSync('missing_members.txt', textReport);
            console.log('📄 Missing members list saved to: missing_members.txt');
        }
        
        console.log('\n✅ Membership check complete!');
        
        // Show summary
        console.log('\n' + '='*80);
        console.log('📊 SUMMARY:');
        console.log('='*80);
        console.log(`Total Registered:        ${allRegisteredNumbers.length} people`);
        console.log(`Currently in Group:      ${inGroup.length} people`);
        console.log(`Still Missing:           ${notInGroup.length} people`);
        console.log(`Success Rate:            ${Math.round((inGroup.length / allRegisteredNumbers.length) * 100)}%`);
        console.log('='*80);
        
    } catch (error) {
        console.error('❌ Error:', error.message);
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
console.log('📋 Checking 66 registered participants\n');
client.initialize();
