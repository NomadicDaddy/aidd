import { QUOTED_LEAD, QUOTED_VALUE } from './secretRules.ts';

// What a stream drops after the start of a secret that is too long to hold was redacted.

/** Enough of a word's end to recognize a name in it. */
export const WORD_END_LENGTH = 64;
/** A value in quotes whose closing quote hasn't arrived. */
export const OPEN_QUOTED = new RegExp(`${QUOTED_LEAD}${QUOTED_VALUE}$`, 'i');

/** What ends a value that is still arriving after its start was redacted. */
export const VALUE_REST = /^[^\s"'\\,;&]+/;
/** A cookie header goes on to the end of its line, past every semicolon. */
const COOKIE_REST = /^[^\r\n"\\]+/;
const COOKIE_START = /^(?:Set-)?Cookie:/i;

export interface Place {
	end: number;
	start: number;
}

/** What belongs to a value in quotes that is still arriving, up to the quote that closes it. */
function quotedRest(quote: string): RegExp {
	const mark = quote.slice(-1);
	if (quote.length > 1) return new RegExp(`^[^${mark}\\r\\n]+`);
	return new RegExp(String.raw`^(?:\\(?:[^\r\n]|$)|[^${mark}\\\r\n])+`);
}

/** What belongs to a secret that is still arriving after its start was redacted. */
export function restOf(text: string, arriving: readonly Place[]): RegExp {
	const quote = OPEN_QUOTED.exec(text)?.groups?.quote;
	if (quote !== undefined) return quotedRest(quote);
	const isCookie = arriving.some(({ start }) =>
		COOKIE_START.test(text.slice(start, start + WORD_END_LENGTH)),
	);
	return isCookie ? COOKIE_REST : VALUE_REST;
}
