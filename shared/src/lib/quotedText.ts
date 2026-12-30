// How a credential's value is read out of running text: up to the quote that closes it, a space or a
// line break. The text can be shell, code or JSON at any depth, so a quote has the backslashes
// before it as a part of itself, and only one with as many closes it.

/** A credential found in a text. */
export interface CredentialSpan {
	/** Where the hidden text ends. */
	end: number;
	/** Where the hidden text starts. Equal to `end` while no value has arrived. */
	from: number;
	/** Set when the text ended before the credential did, so more of it can follow. */
	isOpen: boolean;
	/** A short text that leaves a reader in the same state, for a value too long to hold. */
	lead: string;
	/** What is shown from `start` on, before the hidden text. */
	shown: string;
	/** Where the credential starts, with the name and the quote before it. */
	start: number;
}

export interface Reading {
	end: number;
	/** The quote of a named part that is still open. */
	inner: string;
	stop: 'break' | 'end' | 'line' | 'quote' | 'space';
}

/** The backslashes a quote can have. A longer run is text. */
const ESCAPES_MAX = 15;
export const QUOTE = String.raw`\\{0,${ESCAPES_MAX}}["']`;
/** Where a word can start: also after a line break or a tab written as `\n`, `\r` or `\t`. */
export const WORD_START = String.raw`(?:(?<![\w-])|(?<=\\[nrt]))`;
const QUOTES = new RegExp(QUOTE, 'g');
const QUOTE_AT = new RegExp(QUOTE, 'y');
const STOPS = /[\s\\"']/g;
const NAMED = /=\s{0,8}$/;

/** What follows a quote that closes the text around a value, and not a part of the value. */
export const CLOSER = String.raw`[\s,;:)}\]>|&\\"'\x60]`;
const CLOSES = new RegExp(`^(?:${CLOSER}|$)`);

/** The quote at this place with its backslashes, or an empty string. */
export function quoteAt(text: string, at: number): string {
	QUOTE_AT.lastIndex = at;
	return QUOTE_AT.exec(text)?.[0] ?? '';
}

/** Whether nothing follows but backslashes, which a quote that is still arriving can need. */
export function endsAt(text: string, at: number): boolean {
	return /^\\{0,15}$/.test(text.slice(at, at + ESCAPES_MAX + 1));
}

export function closesAt(text: string, at: number): boolean {
	return CLOSES.test(text.charAt(at));
}

/** Read the quotes that touch here. Returns where they end and which one is open then. */
export function readQuotes(text: string, at: number, open: string): { at: number; open: string } {
	for (let quote = quoteAt(text, at); quote; quote = quoteAt(text, at)) {
		open = open === quote ? '' : quote;
		at += quote.length;
	}
	return { at, open };
}

/** The first quote before the value that is still open when the value's own quote closes. */
export function outerQuote(before: string): string {
	let open: string[] = [];
	for (const [quote] of before.matchAll(QUOTES)) {
		const at = open.lastIndexOf(quote);
		open = at === -1 ? [...open, quote] : open.slice(0, at);
	}
	return open.length > 1 ? (open[0] ?? '') : '';
}

const EMPTY_PAIR = new RegExp(String.raw`(?<!\\)(${QUOTE})\1`);

/**
 * Whether the quotes around a value don't tell where it ends. That is so after an empty pair, and
 * for a value that stands in no quote when the one that ends it stands inside it too.
 */
export function isUnclear(before: string, inside: string, open: string, quote: string): boolean {
	if (EMPTY_PAIR.test(before)) return true;
	return !open && (inside.match(QUOTES)?.includes(quote) ?? false);
}

interface Token {
	/** Where the text after it starts. */
	after: number;
	at: number;
	kind: 'break' | 'end' | 'line' | 'quote' | 'space' | 'text';
}

/** Find the next place that can matter to a value: a space, a quote, or a run of backslashes. */
function nextToken(text: string, from: number): Token {
	STOPS.lastIndex = from;
	const stop = STOPS.exec(text);
	if (!stop) return { after: text.length, at: text.length, kind: 'end' };
	const at = stop.index;
	if (/\s/.test(stop[0]))
		return { after: at + 1, at, kind: /[\r\n]/.test(stop[0]) ? 'line' : 'space' };
	return escapedToken(text, at);
}

/** Read a quote, or the backslashes before something else. */
function escapedToken(text: string, at: number): Token {
	let after = at;
	while (text[after] === '\\') after += 1;
	if (after - at > ESCAPES_MAX) return { after, at: after, kind: 'text' };
	// A quote can still follow the backslashes at the end, so they aren't hidden yet.
	if (after === text.length) return { after, at, kind: 'end' };
	const quote = quoteAt(text, at);
	if (quote) return { after: at + quote.length, at, kind: 'quote' };
	return { after, at, kind: /[nr]/.test(text.charAt(after)) ? 'break' : 'text' };
}

type Role = 'closes' | 'opens' | Token['kind'];

interface Place {
	/** The quote of the named part the reader is in. */
	inner: string;
	/** Whether `name=` stands before the quote. */
	isPart: boolean;
	open: string;
	until: 'line' | 'parts' | 'rest' | 'word';
}

/** What a quote does: open or close a named part, end the value, or belong to it. */
function quoteRole(text: string, { after, at, kind }: Token, place: Place): Role {
	if (kind !== 'quote') return kind;
	if (place.until === 'rest') return 'text';
	const quote = text.slice(at, after);
	if (place.inner) return quote === place.inner ? 'closes' : 'text';
	if (!place.open) return freeQuoteRole(text, after, place);
	return quote === place.open ? ownQuoteRole(text, after, place) : 'text';
}

/**
 * What a quote does in a value that stands in none: it can close the text around the value. What
 * follows the quote decides it, and also whether one after `name=` opens a part.
 */
function freeQuoteRole(text: string, after: number, { isPart, until }: Place): Role {
	const isClosing = until === 'parts' || closesAt(text, after);
	if (isPart && (until === 'parts' || !isClosing)) return 'opens';
	if (!isClosing) return 'text';
	return endsAt(text, after) ? 'end' : 'quote';
}

/** What the quote the value stands in does. The character after it shows it: `a"b` goes on. */
function ownQuoteRole(text: string, after: number, place: Place): Role {
	if (place.until === 'line') return 'quote';
	if (endsAt(text, after)) return 'end';
	if (place.until === 'parts' && place.isPart && !closesAt(text, after)) return 'opens';
	return /[a-z0-9]/i.test(text.charAt(after)) ? 'text' : 'quote';
}

function isEnd(role: Token['kind'], until: Place['until']): role is Reading['stop'] {
	return role !== 'text' && (role !== 'space' || until === 'word');
}

/**
 * Read a value from `from` on.
 * @param open The quote the value stands in, or an empty string. Without one, what follows a quote
 * decides whether it closes the text around the value.
 * @param until `word` ends at a space, `line` goes past spaces, `parts` also past the quotes of
 * named parts such as `response="..."`, and `rest` past every quote to the end of the line.
 */
export function readValue(
	text: string,
	from: number,
	open: string,
	until: Place['until'],
): Reading {
	let inner = '';
	let token = nextToken(text, from);
	for (; ; token = nextToken(text, token.after)) {
		const { after, at } = token;
		const isPart = NAMED.test(text.slice(Math.max(from - 1, at - 9), at));
		const role = quoteRole(text, token, { inner, isPart, open, until });
		if (role === 'opens') inner = text.slice(at, after);
		else if (role === 'closes') inner = '';
		else if (isEnd(role, until)) return { end: at, inner, stop: role };
	}
}
