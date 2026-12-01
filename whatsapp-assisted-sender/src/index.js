#!/usr/bin/env node
'use strict';

/**
 * Coordinator. Commands:
 *   import   copy contacts + send log + message + photo from the old repo
 *   status   how many sent / left, today's count, what's next
 *   preview  print the next N messages exactly as they will be typed
 *   run      assisted sending session (you press Send for every message)
 *   report   write data/report.json
 */

const { readJson } = require('./lib/store');
const P = require('./lib/paths');
const { DataAgent, STATUS } = require('./agents/dataAgent');
const { PacingAgent } = require('./agents/pacingAgent');

function loadSettings() {
    const s = readJson(P.SETTINGS_FILE);
    if (!s) throw new Error(`Cannot read ${P.SETTINGS_FILE}`);
    return s;
}

function printSummary(data, pacing) {
    const s = data.summary();
    console.log(`Recipients: ${s.total}`);
    console.log(`  sent ............ ${s.sent}`);
    console.log(`  not on WhatsApp . ${s.notOnWhatsapp}`);
    if (s.uncertain) console.log(`  uncertain ....... ${s.uncertain}  (old tool stopped mid-send — check these by hand)`);
    console.log(`  remaining ....... ${s.remaining}${s.error ? `  (incl. ${s.error} that failed before, retried)` : ''}`);
    if (pacing) {
        const c = pacing.check();
        const today = data.assistedSendTimes().filter((t) => t >= new Date().setHours(0, 0, 0, 0)).length;
        console.log(`Sent with this tool today: ${today}/${pacing.p.maxPerDay}`);
        if (!c.ok) console.log(`Now: ${c.reason}`);
        const days = Math.ceil(s.remaining / pacing.p.maxPerDay);
        console.log(`At ${pacing.p.maxPerDay}/day the rest takes about ${days} day(s).`);
    }
}

// ---------------------------------------------------------------- commands

function cmdImport(settings) {
    const data = new DataAgent(settings);
    const r = data.importFromSource();
    console.log(`Imported from ${r.source}`);
    console.log(`  old send log entries: ${r.entriesFromOldLog} (${r.updated} new/updated here)`);
    console.log(`  photo: ${r.imageFile ?? 'none found'}`);
    console.log(`  message texts: data/messages.json (edit there if needed)`);
    console.log('');
    data.load();
    printSummary(data, new PacingAgent(settings.pacing, data));
}

function cmdStatus(settings) {
    const data = new DataAgent(settings).load();
    printSummary(data, new PacingAgent(settings.pacing, data));
    const next = data.queue().slice(0, 5);
    if (next.length) {
        console.log('\nNext up:');
        for (const r of next) console.log(`  ${r.name} +${r.number} (${r.sheet})`);
    }
    for (const r of data.uncertain()) console.log(`  uncertain: ${r.name} +${r.number} (${r.sheet})`);
}

function cmdPreview(settings, n) {
    const data = new DataAgent(settings).load();
    const q = data.queue().slice(0, Number(n) || 3);
    for (const [i, r] of q.entries()) {
        console.log(`\n── ${i + 1}. ${r.name} +${r.number} (${r.sheet}, ${r.amount == null ? 'no amount' : `₹${r.amount}`})`);
        console.log(data.render(r));
    }
    console.log(`\nPhoto: ${data.imagePath ?? 'none'}`);
}

function cmdReport(settings) {
    const data = new DataAgent(settings).load();
    console.log(`Saved ${data.writeReport()}`);
}

async function cmdRun(settings) {
    // Loaded here so import/status/preview work before Playwright is installed.
    const { BrowserAgent } = require('./agents/browserAgent');
    const { OperatorAgent } = require('./agents/operatorAgent');

    const data = new DataAgent(settings).load();
    const pacing = new PacingAgent(settings.pacing, data);
    const op = new OperatorAgent();

    printSummary(data, pacing);
    const first = pacing.check();
    if (!first.ok && first.kind === 'stop') {
        op.warn(first.reason);
        op.close();
        return;
    }
    const queue = data.queue();
    if (!queue.length) {
        op.ok('Everyone has been reached. Nothing to do.');
        op.close();
        return;
    }
    if (!data.imagePath) op.warn('No photo found in data/ — messages will be text only.');

    const browser = new BrowserAgent(settings.browser, (m) => op.say(m));
    let stopReason = null;
    try {
        await browser.start();

        for (const [i, r] of queue.entries()) {
            // 1. Guardian: may we prepare another one?
            let gate = pacing.check();
            while (!gate.ok && gate.kind === 'wait') {
                op.warn(gate.reason);
                if ((await op.countdown(gate.until - Date.now(), 'Waiting')) === 'quit') {
                    stopReason = 'You quit.';
                    break;
                }
                gate = pacing.check();
            }
            if (stopReason) break;
            if (!gate.ok) {
                stopReason = gate.reason;
                break;
            }

            const message = data.render(r);

            // 2. Open the chat.
            const opened = await browser.openChat(r.number);
            if (opened === 'invalid') {
                data.mark(r, STATUS.NOT_ON_WHATSAPP);
                op.warn(`${r.name} +${r.number}: not on WhatsApp — marked.`);
                if ((await op.countdown(pacing.afterNoSend().ms, 'Pause')) === 'quit') break;
                continue;
            }
            if (opened !== 'open') {
                op.error(`Chat for +${r.number} did not open. Left in the queue.`);
                if (pacing.problem()) {
                    stopReason = 'Several problems in a row — stopping to be safe. Check WhatsApp Web, then run again.';
                    break;
                }
                continue;
            }

            // 3. Already in this chat? (same number used before)
            if (await browser.alreadyInChat(message)) {
                op.warn(`${r.name} already has this message in the chat.`);
                const a = await op.ask('  m = mark as sent and move on, c = prepare it again anyway, s = skip: ');
                if (a === 'm') {
                    data.mark(r, STATUS.SENT, { note: 'found in chat' });
                    continue;
                }
                if (a !== 'c') continue;
            }

            // 4. Prepare: attach photo + type caption. Never sends.
            const { photo } = await browser.prepare(message, data.imagePath);
            op.card(i + 1, queue.length, r, message, photo);
            op.sendPrompt();

            // 5. Wait for YOU: either you press Send in the browser, or type a command.
            //    A bare Enter or an unknown letter does nothing (keeps waiting).
            const signal = { cancelled: false };
            const sendWatch = browser.waitForManualSend(message, signal);
            let outcome;
            for (;;) {
                const cmd = op.nextCommand();
                outcome = await Promise.race([sendWatch, cmd.promise]);
                cmd.cancel();
                if (['sent', 'logged_out', 'y', 's', 'n', 'q'].includes(outcome)) break;
                op.say('  (still waiting — send it in the browser, or type y / s / n / q)');
            }
            signal.cancelled = true;

            if (outcome === 'logged_out') {
                stopReason = 'WhatsApp Web logged out. Run again and scan the QR code.';
                break;
            }
            if (outcome === 'sent' || outcome === 'y') {
                data.mark(r, STATUS.SENT);
                op.ok(`Sent to ${r.name} (+${r.number})${outcome === 'y' ? ' — marked by you' : ''}.`);
                const warning = await browser.accountWarning();
                if (warning) {
                    stopReason = `WhatsApp shows a warning ("${warning}"). Stopped immediately — do not continue on this number.`;
                    break;
                }
                const wait = pacing.afterSend();
                if (i < queue.length - 1 && (await op.countdown(wait.ms, wait.reason)) === 'quit') break;
                continue;
            }
            if (outcome === 'n') {
                data.mark(r, STATUS.NOT_ON_WHATSAPP, { note: 'marked by operator' });
                op.warn(`Marked ${r.name} as not on WhatsApp.`);
            } else if (outcome === 'q') {
                stopReason = 'You quit. The unsent draft stays in that chat — clear it or send it next time.';
                break;
            } else {
                op.say(`Skipped ${r.name} for now — stays in the queue.`);
            }
            if ((await op.countdown(pacing.afterNoSend().ms, 'Pause')) === 'quit') break;
        }
    } catch (error) {
        stopReason = `Error: ${error.message}`;
    } finally {
        console.log('');
        if (stopReason) op.warn(stopReason);
        data.writeReport();
        printSummary(data, pacing);
        op.close();
        await browser.stop();
    }
}

// ---------------------------------------------------------------- main

async function main() {
    const [command = 'status', arg] = process.argv.slice(2);
    const settings = loadSettings();
    switch (command) {
        case 'import':
            return cmdImport(settings);
        case 'status':
            return cmdStatus(settings);
        case 'preview':
            return cmdPreview(settings, arg);
        case 'report':
            return cmdReport(settings);
        case 'run':
            return cmdRun(settings);
        default:
            console.log('Commands: import | status | preview [n] | run | report');
    }
}

main().catch((error) => {
    console.error(error.message);
    process.exit(1);
});
