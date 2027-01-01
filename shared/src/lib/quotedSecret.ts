import { type CredentialSpan, quoteAt } from './quotedText.ts';
import { QUOTED_LEAD } from './secretRules.ts';

// A secret's value in quotes, with its spaces: it goes on to the quote that closes it, or to the end
// of the line. Whole texts and streams read it here, so both end it at the same place.

const LEAD = new RegExp(QUOTED_LEAD, 'gi');
/** The reader for `Authorization` headers reads these. */
const IS_HEADER = /authorization[\\"'\s:=]*$/i;
/** What follows a quote that closes another text, as in `log("token:", x)`. */
const NO_VALUE = /[\s,;:)}\]>|&\\"']/;
/** A text in quotes with a sign behind it is a name, and its own value can be the secret. */
const SIGN_BEHIND = /\s*[:=]/y;
const QUOTE_OR_LINE_END = /["'\r\n]/g;

interface QuotedEnd {
	end: number;
	/** The text ended before the value did. */
	isOpen: boolean;
}

/** Where the backslashes that end at this place start. */
function startOfBackslashes(text: string, from: number, end: number): number {
	let start = end;
	while (start > from && text[start - 1] === '\\') start -= 1;
	return start;
}

/**
 * Where a value ends that stands in this quote.
 *
 * In JSON inside JSON a quote is written with one, three or seven backslashes, by how deep it
 * stands. One that belongs to the value has as many and one more level's escape before it, and a
 * backslash that belongs to the value is doubled at each level, so what remains tells them apart.
 */
function readToClose(text: string, from: number, quote: string): QuotedEnd {
	const own = quote.length - 1;
	const level = 2 * (own + 1);
	QUOTE_OR_LINE_END.lastIndex = from;
	for (let found = QUOTE_OR_LINE_END.exec(text); found; found = QUOTE_OR_LINE_END.exec(text)) {
		const [character] = found;
		const at = found.index;
		if (/\s/.test(character)) return { end: at, isOpen: false };
		if (character !== quote.slice(-1)) continue;
		const backslashes = at - startOfBackslashes(text, from, at);
		if (backslashes % level === own) return { end: at - own, isOpen: false };
	}
	// Backslashes at the end can belong to the closing quote, so they aren't hidden yet.
	return { end: startOfBackslashes(text, from, text.length), isOpen: true };
}

interface QuotedValue extends QuotedEnd {
	from: number;
	/** What a stream puts before the rest of an open value, so that it stays hidden. */
	lead: string;
	quote: string;
}

/** The value in quotes that starts here, or undefined when no quote or no value does. */
export function readQuotedValue(text: string, at: number): QuotedValue | undefined {
	const quote = quoteAt(text, at);
	const from = at + quote.length;
	if (!quote || NO_VALUE.test(text.charAt(from))) return undefined;
	return { from, lead: `token=${quote}x`, quote, ...readToClose(text, from, quote) };
}

/** The secrets in quotes, in the order they stand. An open one at the end can still be arriving. */
export function findQuotedSecrets(text: string): CredentialSpan[] {
	const spans: CredentialSpan[] = [];
	LEAD.lastIndex = 0;
	for (let lead = LEAD.exec(text); lead; lead = LEAD.exec(text)) {
		const value = readQuotedValue(text, LEAD.lastIndex);
		if (!value || IS_HEADER.test(lead[0])) continue;
		const { quote, ...place } = value;
		const { end, from } = place;
		const start = lead.index;
		spans.push({ ...place, shown: text.slice(start, from), start });
		SIGN_BEHIND.lastIndex = end + quote.length;
		LEAD.lastIndex = SIGN_BEHIND.test(text) ? from : Math.max(end, from);
	}
	return spans;
}
