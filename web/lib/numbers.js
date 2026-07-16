'use strict';

/**
 * Phone-number normalisation shared by every action.
 *
 * The source lists mix bare 10-digit Indian numbers ("9953429551") with fully
 * qualified ones ("919953429551") and the occasional foreign number
 * ("995579115572", Georgia). Everything downstream needs the fully qualified
 * form, so normalisation happens once, here.
 */

const INDIA_COUNTRY_CODE = '91';
const INDIA_LOCAL_LENGTH = 10;
const INDIA_MOBILE_FIRST_DIGIT = /^[6-9]/;

const MIN_E164_DIGITS = 10;
const MAX_E164_DIGITS = 15;

/**
 * @param {string} raw
 * @returns {{ok: true, number: string, assumedIndia: boolean}|{ok: false, input: string, reason: string}}
 */
function normalize(raw) {
    const input = String(raw ?? '').trim();
    const digits = input.replace(/\D/g, '');

    if (!digits) {
        return { ok: false, input, reason: 'no digits' };
    }

    // A bare Indian mobile number: add the country code the APIs require.
    const isBareIndianMobile =
        digits.length === INDIA_LOCAL_LENGTH &&
        INDIA_MOBILE_FIRST_DIGIT.test(digits);

    const number = isBareIndianMobile
        ? `${INDIA_COUNTRY_CODE}${digits}`
        : digits;

    if (number.length < MIN_E164_DIGITS || number.length > MAX_E164_DIGITS) {
        return {
            ok: false,
            input,
            reason: `expected ${MIN_E164_DIGITS}-${MAX_E164_DIGITS} digits, got ${number.length}`,
        };
    }

    return { ok: true, number, assumedIndia: isBareIndianMobile };
}

/**
 * Parse free-form text (one number per line, commas, quotes and trailing notes
 * all tolerated) into a de-duplicated list plus a list of rejects.
 *
 * @param {string} text
 * @returns {{numbers: string[], invalid: Array<{input: string, reason: string}>, assumedIndia: string[]}}
 */
function parseList(text) {
    const tokens = String(text ?? '')
        .split(/[\s,;]+/)
        .map((t) => t.replace(/["']/g, '').trim())
        .filter(Boolean)
        // Drop pure-text tokens (names/notes) rather than reporting them as errors.
        .filter((t) => /\d/.test(t));

    const seen = new Set();
    const numbers = [];
    const invalid = [];
    const assumedIndia = [];

    for (const token of tokens) {
        const result = normalize(token);
        if (!result.ok) {
            invalid.push({ input: result.input, reason: result.reason });
            continue;
        }
        if (seen.has(result.number)) continue;
        seen.add(result.number);
        numbers.push(result.number);
        if (result.assumedIndia) assumedIndia.push(result.number);
    }

    return { numbers, invalid, assumedIndia };
}

/** WhatsApp's contact id form, e.g. "919953429551@c.us". */
function toChatId(number) {
    return `${number}@c.us`;
}

/**
 * True when a group member id and a registered number refer to the same person.
 * Group ids may arrive as @lid identities or without a country code, so compare
 * on suffixes rather than requiring an exact match.
 */
function isSamePerson(memberDigits, registeredDigits) {
    if (!memberDigits || !registeredDigits) return false;
    return (
        memberDigits === registeredDigits ||
        memberDigits.endsWith(registeredDigits) ||
        registeredDigits.endsWith(memberDigits)
    );
}

module.exports = {
    normalize,
    parseList,
    toChatId,
    isSamePerson,
    INDIA_COUNTRY_CODE,
};
