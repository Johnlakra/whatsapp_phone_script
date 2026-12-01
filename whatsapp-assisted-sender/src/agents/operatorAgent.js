'use strict';

/**
 * Operator agent — you. Reads your one-letter commands in the terminal and
 * prints what is happening. Nothing is sent without you.
 */

const readline = require('readline');

const C = {
    dim: (s) => `\x1b[2m${s}\x1b[0m`,
    bold: (s) => `\x1b[1m${s}\x1b[0m`,
    green: (s) => `\x1b[32m${s}\x1b[0m`,
    yellow: (s) => `\x1b[33m${s}\x1b[0m`,
    red: (s) => `\x1b[31m${s}\x1b[0m`,
    cyan: (s) => `\x1b[36m${s}\x1b[0m`,
};

class OperatorAgent {
    constructor() {
        this.rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        this.waiting = null;
        this.rl.on('line', (line) => {
            const resolve = this.waiting;
            this.waiting = null;
            resolve?.(line.trim().toLowerCase());
        });
        this.rl.on('SIGINT', () => {
            const resolve = this.waiting;
            this.waiting = null;
            if (resolve) resolve('q');
            else process.exit(130);
        });
    }

    /** Next line you type. `cancel()` drops the wait without consuming input. */
    nextCommand() {
        let cancel;
        const promise = new Promise((resolve) => {
            this.waiting = resolve;
            cancel = () => {
                if (this.waiting === resolve) this.waiting = null;
            };
        });
        return { promise, cancel };
    }

    async ask(question) {
        process.stdout.write(question);
        return this.nextCommand().promise;
    }

    say(msg) {
        console.log(msg);
    }
    ok(msg) {
        console.log(C.green(`✔ ${msg}`));
    }
    warn(msg) {
        console.log(C.yellow(`! ${msg}`));
    }
    error(msg) {
        console.log(C.red(`✖ ${msg}`));
    }

    card(index, total, r, message, photo) {
        const amount = r.amount == null ? 'no amount' : `₹${Number(r.amount).toLocaleString('en-IN')}`;
        console.log('');
        console.log(C.bold(C.cyan(`── [${index}/${total}] ${r.name}  +${r.number}  (${r.sheet} · ${amount})`)));
        console.log(C.dim(message.split('\n').map((l) => `   ${l}`).join('\n')));
        console.log(photo ? C.dim('   [photo attached]') : C.yellow('   [no photo attached — attach it by hand if needed]'));
    }

    sendPrompt() {
        console.log(
            C.bold('→ Check the message in the browser and press Send there yourself.') +
                C.dim('\n  I will notice when it is sent. Or type:  y = I sent it   s = skip for now   n = not on WhatsApp   q = quit'),
        );
    }

    /**
     * Wait `ms`, showing a countdown. Only "q" ends it early (quits).
     * @returns {Promise<'done'|'quit'>}
     */
    async countdown(ms, label) {
        const end = Date.now() + ms;
        let quit = false;
        let cmd;
        const listen = () => {
            cmd = this.nextCommand();
            cmd.promise.then((c) => {
                if (c === 'q') quit = true;
                else if (Date.now() < end) listen();
            });
        };
        listen();
        while (!quit && Date.now() < end) {
            const left = Math.ceil((end - Date.now()) / 1000);
            const mm = String(Math.floor(left / 60)).padStart(2, '0');
            const ss = String(left % 60).padStart(2, '0');
            process.stdout.write(`\r${C.dim(`${label}: next message in ${mm}:${ss}  (q + Enter to quit)`)}   `);
            await new Promise((r) => setTimeout(r, 1000));
        }
        cmd.cancel();
        process.stdout.write('\n');
        return quit ? 'quit' : 'done';
    }

    close() {
        this.rl.close();
    }
}

module.exports = { OperatorAgent, C };
