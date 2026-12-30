import {
	closesAt,
	type CredentialSpan,
	isUnclear,
	outerQuote,
	quoteAt,
	type Reading,
	readQuotes,
	readValue,
} from './quotedText.ts';

// How far the hidden text of an `Authorization` header goes, once its credential is read.

/** The exact spelling counts inside a longer word too, as in `proxyAuthorization`. */
export const TITLE_CASE = 'Authorization';

export interface Credential {
	end: number;
	/** More than one word is hidden: a scheme and what follows it. */
	hasScheme: boolean;
	/** The quote of a named part that is still open. */
	inner: string;
	/** The credential is a list of named parts and goes on to the end of the header. */
	isParts: boolean;
	open: string;
	stop: Reading['stop'];
	/** The last word that was read. */
	word: string;
}

type Rest = Pick<CredentialSpan, 'end' | 'isOpen' | 'lead'>;

/** The shortest header that leaves a reader inside the same value. */
function leadFor({ inner, isParts, open }: Credential): string {
	const part = inner || isParts ? `x=${inner}x/` : 'x/';
	return `${open}${TITLE_CASE}: ${isParts ? 'Digest ' : ''}${part}`;
}

/** A token can follow `Bearer` on the next line. The rule for one finds it if the word stays. */
function beforeBearer(text: string, end: number): number {
	return end - (/Bearer\s*$/.exec(text.slice(Math.max(0, end - 32), end))?.[0].length ?? 0);
}

interface Unpaired {
	/** Where the text goes on. */
	after: number;
	/** The first quote that is still open, or an empty string. */
	outer: string;
	until: 'line' | 'rest';
}

/** Where the text goes on after a value whose quotes don't pair up. */
function findUnpaired(
	text: string,
	before: string,
	inside: string,
	{ end, open, stop }: Credential,
): undefined | Unpaired {
	const quote = stop === 'quote' ? quoteAt(text, end) : '';
	if (!quote) return undefined;
	const outer = outerQuote(before);
	if (outer) return { after: end + quote.length, outer, until: 'line' };
	// What follows the last of several quotes that touch shows whether they close anything.
	const { at: after } = readQuotes(text, end, '');
	if (isUnclear(before, inside, open, quote)) return { after, outer, until: 'rest' };
	return open || closesAt(text, after) ? undefined : { after, outer, until: 'line' };
}

/**
 * Find where the hidden text ends. Where the quotes don't pair up, nothing shows where the value
 * ends, so it goes on to the quote that is still open or to the end of the line.
 */
export function readRest(text: string, start: number, from: number, value: Credential): Rest {
	const { end, stop } = value;
	const read = { end, isOpen: stop === 'end', lead: leadFor(value) };
	const unpaired = findUnpaired(text, text.slice(start, from), text.slice(from, end), value);
	if (!unpaired) return read;
	const { after, outer, until } = unpaired;
	const rest = readValue(text, after, outer, until);
	const isOpen = rest.stop === 'end';
	if (rest.end === after && !isOpen) return read;
	const inner = outer.endsWith('"') ? "'" : '"';
	const lead = outer ? `${inner}x${inner},x/` : 'x=x"x/';
	return {
		end: isOpen ? rest.end : beforeBearer(text, rest.end),
		isOpen,
		lead: `${outer}${TITLE_CASE}: ${lead}`,
	};
}
