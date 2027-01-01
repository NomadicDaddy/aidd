import type { CredentialSpan } from './quotedText.ts';

import { readQuotedValue } from './quotedSecret.ts';
import { SECRET_NAME } from './secretRules.ts';

/** How far back from the end of a hidden text a name is looked for. */
const TAIL_LENGTH = 64;
/** The name of a secret at the end, with what can stand between it and its value. */
const NAME_AT_END = new RegExp(String.raw`(Bearer|${SECRET_NAME})[\\"'\s:=]*$`, 'i');
const COOKIE_AT_END = /(?<=Cookie)(?::\s*[^\r\n"\\]*)?$/i;
const SIGN = /\\*["']?\s*[:=]\s*/y;
const VALUE = /\\*["']?[^\s"'\\,;&]+/y;
const AFTER_BEARER = /\s+[A-Za-z0-9._~+/=-]+/y;
const COOKIE_VALUE = /:\s*[^\r\n"\\]+/y;

function endOfMatch(pattern: RegExp, text: string, at: number): number {
	pattern.lastIndex = at;
	return pattern.test(text) ? pattern.lastIndex : at;
}

/** The end of the value behind a secret's name, in quotes or without, or the name's own end. */
function readAssigned(text: string, at: number): number {
	const from = endOfMatch(SIGN, text, at);
	if (from === at) return at;
	return readQuotedValue(text, from)?.end ?? endOfMatch(VALUE, text, from);
}

/** The end of the cookies whose header's name stands near the end of a hidden text. */
function readCookie(text: string, start: number, end: number): number {
	const cookie = COOKIE_AT_END.exec(text.slice(start, end));
	return cookie ? endOfMatch(COOKIE_VALUE, text, start + cookie.index) : end;
}

/** The end of the secret whose name stands at the end of a hidden text, or that text's own end. */
function readNext(text: string, from: number, end: number): number {
	const start = Math.max(from, end - TAIL_LENGTH);
	const cookieEnd = readCookie(text, start, end);
	if (cookieEnd > end) return cookieEnd;
	const found = NAME_AT_END.exec(text.slice(start, end));
	if (!found) return end;
	const [, name = ''] = found;
	const nameEnd = start + found.index + name.length;
	const isBearer = name.toLowerCase() === 'bearer';
	return Math.max(
		end,
		isBearer ? endOfMatch(AFTER_BEARER, text, nameEnd) : readAssigned(text, nameEnd),
	);
}

/**
 * Where a hidden text has to end. What is hidden can hold the name of the next secret, as in
 * `Authorization: Bearer` without a token and `x-api-key: <value>` below it. Without its name no rule
 * would find that value, so it is hidden, too.
 */
export function endOverNextSecret(text: string, { end, from, isOpen }: CredentialSpan): number {
	if (isOpen) return end;
	let last = end;
	for (let next = readNext(text, from, last); next > last; next = readNext(text, from, last)) {
		last = next;
	}
	return last;
}
