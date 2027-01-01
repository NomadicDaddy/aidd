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

/** How far a hidden text goes, and whether more of it can arrive. */
type Extent = Pick<CredentialSpan, 'end' | 'isOpen' | 'lead'>;

/** The value behind a secret's name, in quotes or without, or nothing more than the name. */
function readAssigned(text: string, at: number, name: Extent): Extent {
	const from = endOfMatch(SIGN, text, at);
	if (from === at) return name;
	return readQuotedValue(text, from) ?? { ...name, end: endOfMatch(VALUE, text, from) };
}

/** The end of the cookies whose header's name stands near the end of a hidden text. */
function readCookie(text: string, start: number, end: number): number {
	const cookie = COOKIE_AT_END.exec(text.slice(start, end));
	return cookie ? endOfMatch(COOKIE_VALUE, text, start + cookie.index) : end;
}

/** The secret whose name stands at the end of a hidden text, or that text's own extent. */
function readNext(text: string, from: number, hidden: Extent): Extent {
	const { end } = hidden;
	const start = Math.max(from, end - TAIL_LENGTH);
	const cookieEnd = readCookie(text, start, end);
	if (cookieEnd > end) return { ...hidden, end: cookieEnd };
	const found = NAME_AT_END.exec(text.slice(start, end));
	if (!found) return hidden;
	const [, name = ''] = found;
	const nameEnd = start + found.index + name.length;
	return name.toLowerCase() === 'bearer'
		? { ...hidden, end: endOfMatch(AFTER_BEARER, text, nameEnd) }
		: readAssigned(text, nameEnd, hidden);
}

/**
 * How far a hidden text has to go. What is hidden can hold the name of the next secret, as in
 * `Authorization: Bearer` without a token and `x-api-key: <value>` below it. Without its name no rule
 * would find that value, so it is hidden, too.
 */
export function goOverNextSecret(
	text: string,
	{ end, from, isOpen, lead }: CredentialSpan,
): Extent {
	let last: Extent = { end, isOpen, lead };
	while (!last.isOpen) {
		const next = readNext(text, from, last);
		if (next.end <= last.end) return last;
		last = { end: next.end, isOpen: next.isOpen, lead: next.lead };
	}
	return last;
}
