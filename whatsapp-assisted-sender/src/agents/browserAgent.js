'use strict';

/**
 * Browser agent — drives WhatsApp Web with Playwright, doing only what you
 * would do by hand: open the chat, attach the photo, type the caption.
 *
 * It NEVER presses Send. New lines are typed with Shift+Enter, and no code
 * path presses a plain Enter or clicks the send button. You review the
 * prepared message in the browser and send it yourself; the agent then
 * notices the message in the chat and reports it.
 */

const { chromium } = require('playwright');
const S = require('../lib/selectors');
const { fingerprint } = require('../lib/messages');
const P = require('../lib/paths');

// Enough characters to cover name AND amount, so two sheets' messages differ.
const PROBE_LEN = 150;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const any = (list) => (Array.isArray(list) ? list.join(', ') : list);
const jitter = (min, max) => sleep(Math.round(min + Math.random() * (max - min)));

class BrowserAgent {
    constructor(browserSettings, say) {
        this.cfg = browserSettings ?? {};
        this.say = say;
        this.context = null;
        this.page = null;
    }

    async start() {
        const opts = { headless: false, viewport: null, args: ['--start-maximized'] };
        if (this.cfg.channel) opts.channel = this.cfg.channel;
        try {
            this.context = await chromium.launchPersistentContext(P.PROFILE_DIR, opts);
        } catch (error) {
            if (!opts.channel) throw error;
            this.say(`Could not start "${opts.channel}" (${error.message.split('\n')[0]}). Using Playwright's Chromium instead.`);
            delete opts.channel;
            this.context = await chromium.launchPersistentContext(P.PROFILE_DIR, opts);
        }
        this.page = this.context.pages()[0] ?? (await this.context.newPage());
        await this.page.goto('https://web.whatsapp.com/', { waitUntil: 'domcontentloaded' });
        await this.waitForLogin();
    }

    async waitForLogin() {
        const deadline = Date.now() + (this.cfg.loginTimeoutMinutes ?? 5) * 60_000;
        let toldQr = false;
        while (Date.now() < deadline) {
            if (await this.visible(S.loggedIn)) {
                this.say('WhatsApp Web is logged in.');
                await sleep(5000); // let chats finish syncing
                return;
            }
            if (!toldQr && (await this.visible(S.qrCode))) {
                this.say('Scan the QR code in the browser: WhatsApp on your phone → Linked devices → Link a device.');
                toldQr = true;
            }
            await sleep(1000);
        }
        throw new Error('Not logged in to WhatsApp Web in time. Run again and scan the QR code.');
    }

    async visible(selectors) {
        try {
            return await this.page.locator(any(selectors)).first().isVisible();
        } catch {
            return false;
        }
    }

    async loggedOut() {
        return (await this.visible(S.qrCode)) && !(await this.visible(S.loggedIn));
    }

    async pageText() {
        try {
            return await this.page.locator('body').innerText({ timeout: 3000 });
        } catch {
            return '';
        }
    }

    /** A ban / restriction notice anywhere on the page. */
    async accountWarning() {
        const text = await this.pageText();
        const m = text.match(S.accountWarningText);
        return m ? m[0] : null;
    }

    /**
     * Open the chat with WhatsApp's own click-to-chat link.
     * @returns {'open'|'invalid'|'timeout'}
     */
    async openChat(number) {
        await this.page.goto(`https://web.whatsapp.com/send?phone=${number}`, { waitUntil: 'domcontentloaded' });
        const deadline = Date.now() + 60_000;
        while (Date.now() < deadline) {
            if (await this.visible(S.composeBox)) {
                await sleep(2500); // let the history render
                return 'open';
            }
            const text = await this.pageText();
            if (S.invalidNumberText.test(text)) return 'invalid';
            await sleep(700);
        }
        return 'timeout';
    }

    async outgoingTexts(limit = 15) {
        try {
            const all = await this.page.locator(S.outgoingMessage).allInnerTexts();
            return all.slice(-limit);
        } catch {
            return [];
        }
    }

    /** True when this exact message already sits in the open chat. */
    async alreadyInChat(message) {
        const probe = fingerprint(message).slice(0, PROBE_LEN);
        if (probe.length < 15) return false;
        const texts = await this.outgoingTexts(30);
        return texts.some((t) => fingerprint(t).includes(probe));
    }

    /** Type text without ever sending: new lines use Shift+Enter. */
    async typeMessage(text) {
        const lines = String(text).split('\n');
        for (const [i, line] of lines.entries()) {
            if (line) await this.page.keyboard.insertText(line);
            if (i < lines.length - 1) await this.page.keyboard.press('Shift+Enter');
            await jitter(60, 220);
        }
    }

    /**
     * Attach the photo and type the caption, then stop. Falls back to typing
     * the text in the normal box if the photo cannot be attached.
     * @returns {{photo: boolean}}
     */
    async prepare(message, imagePath) {
        if (imagePath) {
            try {
                await this.attachPhoto(imagePath);
                const caption = this.page.locator(any(S.captionBox)).first();
                await caption.waitFor({ state: 'visible', timeout: 15_000 });
                await caption.click();
                await jitter(300, 700);
                await this.typeMessage(message);
                return { photo: true };
            } catch (error) {
                this.say(`Could not attach the photo automatically (${error.message.split('\n')[0]}).`);
                await this.page.keyboard.press('Escape').catch(() => {});
                await sleep(800);
            }
        }
        const box = this.page.locator(any(S.composeBox)).first();
        await box.click();
        await jitter(300, 700);
        await this.typeMessage(message);
        return { photo: false };
    }

    async attachPhoto(imagePath) {
        const input = this.page.locator(S.photoInput).first();
        if (!(await input.count())) {
            await this.page.locator(any(S.attachButton)).first().click({ timeout: 10_000 });
            await jitter(400, 900);
        }
        await input.waitFor({ state: 'attached', timeout: 10_000 });
        await input.setInputFiles(imagePath);
    }

    /**
     * Resolves 'sent' once YOU have sent the message: the photo preview has
     * closed and the newest outgoing message matches it. Stops when
     * `signal.cancelled` is set (e.g. you typed a command instead).
     */
    async waitForManualSend(message, signal) {
        const probe = fingerprint(message).slice(0, PROBE_LEN);
        while (!signal.cancelled) {
            const previewOpen = await this.visible(S.captionBox);
            if (!previewOpen) {
                const last = (await this.outgoingTexts(3)).map(fingerprint);
                if (last.some((t) => t.includes(probe))) return 'sent';
            }
            if (await this.loggedOut()) return 'logged_out';
            await sleep(800);
        }
        return 'cancelled';
    }

    async stop() {
        await this.context?.close().catch(() => {});
    }
}

module.exports = { BrowserAgent };
