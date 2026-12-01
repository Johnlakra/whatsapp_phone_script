'use strict';

/**
 * Pacing agent — the "guardian". Decides WHEN the next message may be
 * prepared. Everything here errs on the slow side: the old run was banned
 * after ~55 messages sent ~6 seconds apart.
 *
 *  - random gap of minGap–maxGap seconds after every send
 *  - a longer break every few messages
 *  - hourly and daily caps (counted only over sends made by this tool)
 *  - only inside active hours
 *
 * The gaps cannot be skipped from the keyboard on purpose.
 */

const HOUR = 60 * 60 * 1000;

const randInt = (min, max) => Math.round(min + Math.random() * (max - min));

function parseClock(hhmm, base) {
    const [h, m] = String(hhmm).split(':').map(Number);
    const d = new Date(base);
    d.setHours(h, m || 0, 0, 0);
    return d;
}

class PacingAgent {
    constructor(pacing, dataAgent) {
        this.p = pacing;
        this.data = dataAgent;
        this.sinceBreak = 0;
        this.nextBreakAfter = randInt(...this.p.breakEvery);
        this.problemsInARow = 0;
    }

    /** Can we prepare a message now? {ok} | {ok:false, kind:'wait'|'stop', reason, until?} */
    check(now = new Date()) {
        const times = this.data.assistedSendTimes();

        const start = parseClock(this.p.activeHours.start, now);
        const end = parseClock(this.p.activeHours.end, now);
        if (now < start || now >= end) {
            return {
                ok: false,
                kind: 'stop',
                reason: `Outside active hours (${this.p.activeHours.start}–${this.p.activeHours.end}). Come back then.`,
            };
        }

        const dayStart = new Date(now);
        dayStart.setHours(0, 0, 0, 0);
        const today = times.filter((t) => t >= dayStart.getTime()).length;
        if (today >= this.p.maxPerDay) {
            return {
                ok: false,
                kind: 'stop',
                reason: `Daily limit reached (${today}/${this.p.maxPerDay} today). Continue tomorrow — the queue resumes automatically.`,
            };
        }

        const lastHour = times.filter((t) => t > now.getTime() - HOUR).sort((a, b) => a - b);
        if (lastHour.length >= this.p.maxPerHour) {
            return {
                ok: false,
                kind: 'wait',
                reason: `Hourly limit reached (${this.p.maxPerHour}/hour)`,
                until: new Date(lastHour[lastHour.length - this.p.maxPerHour] + HOUR + 30_000),
            };
        }

        return { ok: true, today, remainingToday: this.p.maxPerDay - today };
    }

    /** Call after a confirmed send. Returns how long to wait and why. */
    afterSend() {
        this.problemsInARow = 0;
        this.sinceBreak += 1;
        if (this.sinceBreak >= this.nextBreakAfter) {
            this.sinceBreak = 0;
            this.nextBreakAfter = randInt(...this.p.breakEvery);
            return { ms: randInt(...this.p.breakMinutes) * 60_000, reason: 'Break' };
        }
        return { ms: randInt(this.p.minGapSeconds, this.p.maxGapSeconds) * 1000, reason: 'Gap' };
    }

    /** Short pause after a skip / not-on-WhatsApp, so chats are not opened back to back. */
    afterNoSend() {
        return { ms: randInt(20, 45) * 1000, reason: 'Pause' };
    }

    /** Returns true when too many things went wrong in a row and we should stop. */
    problem() {
        this.problemsInARow += 1;
        return this.problemsInARow >= this.p.stopAfterConsecutiveProblems;
    }
}

module.exports = { PacingAgent };
