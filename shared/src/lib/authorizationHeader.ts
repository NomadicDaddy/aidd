import {
	CLOSER,
	closesAt,
	type CredentialSpan,
	endsAt,
	outerQuote,
	QUOTE,
	quoteAt,
	type Reading,
	readQuotes,
	readValue,
} from './quotedText.ts';
import { SECRET_FIELD } from './secretRules.ts';

// An `Authorization` header in running text, in any letter case and also as the end of a longer name
// such as `Proxy-Authorization`. One description covers a header line, JSON, a shell command and
// code: between the name and its value can stand quotes, a closing bracket, spaces, one colon or
// equals sign, and one comma or plus with a quote on both sides.

const HEADER_NAME = /authorization/gi;
/** The exact spelling counts inside a longer word too, as in `proxyAuthorization`. */
const TITLE_CASE = 'Authorization';
const NAME_START = /(?:[^a-z0-9]|\\[nrt]|^)$/i;
const QUOTE_BEFORE = new RegExp(`(?<!\\\\)${QUOTE}$`);

// A tab written as `\t`, as in JSON, is a space too.
const SPACES = /(?:\s|\\{1,15}t)*/y;
const SPACES_IN_LINE = /(?:[^\S\r\n]|\\{1,15}t)*/y;

/** Schemes after which the next word is the credential, whatever it looks like. */
const KNOWN_SCHEME =
	/^[^a-z0-9]*(?:apikey|aws4-hmac-sha256|basic|bearer|digest|negotiate|ntlm|token)(?:\\{1,15}t)*$/i;
/** As the rule for a Bearer token has it, which also takes a token on the next line. */
const BEARER = /Bearer(?:\s|\\{1,15}t)*$/;
/** A word that can be a scheme aidd doesn't know. A longer one is a credential itself. */
const SCHEME = /^[^a-z0-9]*[a-z][\w.-]{0,31}(?:\\{1,15}t)*$/i;
/** A named part such as `username="a"`. The equals signs that end a base64 value aren't one. */
const NAMED_PART = new RegExp(
	String.raw`[a-z][\w.*-]{0,63}=(?!=*(?:\s|\\{1,15}[nr]|$|(${QUOTE})(?!\1)(?:${CLOSER}|$)))`,
	'iy',
);
const WORD_MAX = 1024;
/** The name of another header, in a list of them. */
const HEADER_LIKE = /^[a-z]+(?:-[a-z]+)+$/i;

interface Part {
	at: number;
	/** The text ended here, so a value can still follow. */
	isOpen: boolean;
	joint: string;
	open: string;
}

interface Credential {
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

/** What stands between a header's name and its value. */
interface Gap {
	/** Where the quotes before the value start. */
	from: number;
	/** Whether a colon or an equals sign follows the name. */
	hasSign: boolean;
	part: Part;
}

function skip(pattern: RegExp, text: string, at: number): number {
	pattern.lastIndex = at;
	pattern.exec(text);
	return pattern.lastIndex;
}

function looksLikeCredential(word: string): boolean {
	// No sentence has a word this long.
	if (word.length > WORD_MAX) return true;
	const inside = word.replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, '');
	if (word.length < 16) return false;
	return /[^a-z]/i.test(inside) || (/[a-z]/.test(inside) && /.[A-Z]/.test(inside));
}

function isNamedPart(text: string, at: number): boolean {
	NAMED_PART.lastIndex = at;
	return NAMED_PART.test(text);
}

/** Read the quotes after a comma or a plus. */
function readJoined(text: string, at: number, joint: string): Part {
	const part = readQuotes(text, at, '');
	return { ...part, isOpen: endsAt(text, part.at), joint };
}

/** Go from the quotes at this place into the next quoted part, if a comma or a plus joins them. */
function readJoint(text: string, start: number, quoted: string, isQuoted: boolean): Part {
	const { at, open } = readQuotes(text, start, quoted);
	const here: Part = { at, isOpen: endsAt(text, at), joint: '', open };
	return here.isOpen || (at === start && !isQuoted) ? here : findJoint(text, here);
}

function findJoint(text: string, here: Part): Part {
	const sign = skip(SPACES, text, here.at);
	const joint = /[,+]/.test(text.charAt(sign)) ? text.charAt(sign) : '';
	const next = joint ? skip(SPACES, text, sign + 1) : sign;
	if (endsAt(text, next)) return { ...here, isOpen: true };
	return joint && quoteAt(text, next) ? readJoined(text, next, joint) : here;
}

/** Whether a value can start here: a quote that closed, or one before a space, ends the header. */
function startsValue(text: string, part: Part, before: number): boolean {
	if (part.at === before || part.joint) return !/^\s?$/.test(text.charAt(part.at));
	return part.open ? /\S/.test(text.charAt(part.at)) : !closesAt(text, part.at);
}

/** Go past the spaces after a scheme to where its credential can start. */
function readAfterScheme(text: string, { end, open, word }: Credential): Part | undefined {
	const isBearer = BEARER.test(word);
	if (!isBearer && !KNOWN_SCHEME.test(word) && !SCHEME.test(word)) return undefined;
	const gap = skip(isBearer ? SPACES : SPACES_IN_LINE, text, end);
	const next = readJoint(text, gap, open, false);
	return next.isOpen || startsValue(text, next, gap) ? next : undefined;
}

/** Whether the word after a scheme belongs to it. */
function isCredential(scheme: string, word: string, joint: string): boolean {
	if (word === '') return false;
	if (looksLikeCredential(word)) return true;
	return joint !== ',' && (BEARER.test(scheme) || KNOWN_SCHEME.test(scheme));
}

/** Where a word stops: at a sign too, if it's a name such as in `password = x`. */
function stopAfter(text: string, word: string, { end, stop }: Reading): 'sign' | Reading['stop'] {
	if (stop === 'end' || !SECRET_FIELD.test(word)) return stop;
	const at = skip(SPACES, text, end);
	if (at === text.length) return 'end';
	return /[:=]/.test(text.charAt(at)) ? 'sign' : stop;
}

/** The rule for a Bearer token finds one after any word, so `Basic Bearer <token>` goes on. */
function endUnlessBearer(credential: Credential): Credential {
	return BEARER.test(credential.word) ? credential : { ...credential, stop: 'quote' };
}

/** Read the word after a scheme, and take it into the credential if it belongs there. */
function readNext(text: string, credential: Credential, next: Part): Credential {
	const { at, open } = next;
	const isParts = isNamedPart(text, at);
	const value = readValue(text, at, open, isParts ? 'parts' : 'word');
	const word = text.slice(at, value.end);
	const stop = stopAfter(text, word, value);
	// The rule for `name = value` hides the value, so the name has to stay for it.
	if (stop === 'sign') return { ...credential, stop: 'quote' };
	const isTaken = isParts || isCredential(credential.word, word, next.joint);
	const taken = isTaken ? { ...value, hasScheme: true, isParts, open, word } : credential;
	// The text can end before it shows whether this word belongs to the credential.
	if (stop === 'end') return { ...taken, stop };
	return isTaken ? endUnlessBearer(taken) : { ...credential, stop: 'quote' };
}

/** Whether another word can follow. After `Bearer` it can stand on the next line. */
function goesOnAfter({ stop, word }: Credential): boolean {
	return stop === 'space' || (stop === 'line' && BEARER.test(word));
}

/** Read the word at `part`, and what belongs to it when it is a scheme. */
function readCredential(text: string, { at, open }: Part): Credential {
	const first = readValue(text, at, open, 'word');
	const word = text.slice(at, first.end);
	let credential: Credential = { ...first, hasScheme: false, isParts: false, open, word };
	while (goesOnAfter(credential)) {
		const next = readAfterScheme(text, credential);
		if (!next) break;
		if (next.isOpen) return { ...credential, stop: 'end' };
		credential = readNext(text, credential, next);
	}
	return credential;
}

/** Go past the quotes and the bracket after a name, as in `headers["Authorization"]`. */
function readNameEnd(text: string, nameEnd: number, opener: string): { at: number; open: string } {
	const { at, open } = readQuotes(text, nameEnd, opener);
	return { at: at > nameEnd && text[at] === ']' ? at + 1 : at, open };
}

/** Go from the end of the header's name to its value. */
function readGap(text: string, nameEnd: number, opener: string): Gap | undefined {
	const named = readNameEnd(text, nameEnd, opener);
	const isQuoted = named.at > nameEnd;
	const at = skip(SPACES, text, named.at);
	const hasSign = /[:=]/.test(text.charAt(at));
	const from = hasSign ? skip(SPACES, text, at + 1) : at;
	const part = readJoint(text, from, named.open, isQuoted && !hasSign);
	if (part.isOpen) return { from, hasSign, part };
	if (!hasSign && !part.joint) return undefined;
	return startsValue(text, part, from) ? { from, hasSign, part } : undefined;
}

/** Whether a word after a comma is the header's value. It can also be the next entry of a list. */
function isEntryHidden(word: string, value: Credential, hasSign: boolean): boolean {
	if (value.hasScheme || value.stop === 'end') return true;
	return looksLikeCredential(word) && (hasSign || !HEADER_LIKE.test(word));
}

/** What stands before the value. In the exact spelling the name goes with the value. */
function shownBefore(text: string, start: number, name: number, { from, part }: Gap): string {
	const isDropped = !part.joint && text.startsWith(`${TITLE_CASE}:`, name);
	if (!isDropped) return text.slice(start, part.at);
	return text.slice(start, name) + text.slice(from, part.at);
}

/** The shortest header that leaves a reader inside the same value. */
function leadFor({ inner, isParts, open }: Credential): string {
	const part = inner || isParts ? `x=${inner}x/` : 'x/';
	return `${open}${TITLE_CASE}: ${isParts ? 'Digest ' : ''}${part}`;
}

/** Where the text goes on after a value whose quotes don't pair up, and the quote still open. */
function findUnpaired(
	text: string,
	before: string,
	{ end, open, stop }: Credential,
): { after: number; outer: string } | undefined {
	const quote = stop === 'quote' ? quoteAt(text, end) : '';
	const after = end + quote.length;
	const outer = outerQuote(before);
	const isUnpaired = outer !== '' || (!open && !closesAt(text, after));
	return quote && isUnpaired ? { after, outer } : undefined;
}

/**
 * Find where the hidden text ends. Where the quotes don't pair up, nothing shows where the value
 * ends, so it goes on to the quote that is still open or to the end of the line.
 */
function readRest(text: string, before: string, value: Credential): Rest {
	const { end, stop } = value;
	const read = { end, isOpen: stop === 'end', lead: leadFor(value) };
	const unpaired = findUnpaired(text, before, value);
	if (!unpaired) return read;
	const { after, outer } = unpaired;
	const rest = readValue(text, after, outer, 'line');
	const isOpen = rest.stop === 'end';
	if (rest.end === after && !isOpen) return read;
	const inner = outer.endsWith('"') ? "'" : '"';
	const lead = outer ? `${inner}x${inner},x/` : 'x=x"x/';
	return { end: rest.end, isOpen, lead: `${outer}${TITLE_CASE}: ${lead}` };
}

/** Read the header whose name ends at `nameEnd`, or return undefined when it has no value. */
function readHeader(text: string, start: number, nameEnd: number): CredentialSpan | undefined {
	const { length } = text;
	const waiting = { end: length, from: length, isOpen: true, lead: '', shown: text.slice(start) };
	const name = nameEnd - TITLE_CASE.length;
	const gap = readGap(text, nameEnd, text.slice(start, name));
	if (!gap) return undefined;
	const { hasSign, part } = gap;
	if (part.isOpen) return { ...waiting, start };
	const value = readCredential(text, part);
	const isOpen = value.stop === 'end';
	const word = text.slice(part.at, value.end);
	if (!word) return isOpen ? { ...waiting, start } : undefined;
	if (part.joint === ',' && !isEntryHidden(word, value, hasSign)) return undefined;
	const shown = shownBefore(text, start, name, gap);
	const rest = readRest(text, text.slice(start, part.at), value);
	return { ...rest, from: part.at, shown, start };
}

/** The quote before a header's name, or undefined when the name only ends a longer word. */
function readOpener(text: string, name: RegExpExecArray): string | undefined {
	const before = text.slice(Math.max(0, name.index - 17), name.index);
	if (name[0] !== TITLE_CASE && !NAME_START.test(before)) return undefined;
	return QUOTE_BEFORE.exec(before)?.[0] ?? '';
}

/** The Authorization headers in a text, in order. */
export function findAuthorizationHeaders(text: string): CredentialSpan[] {
	const spans: CredentialSpan[] = [];
	HEADER_NAME.lastIndex = 0;
	for (let name = HEADER_NAME.exec(text); name; name = HEADER_NAME.exec(text)) {
		const nameEnd = name.index + name[0].length;
		const quote = readOpener(text, name);
		if (quote === undefined) continue;
		const span = readHeader(text, name.index - quote.length, nameEnd);
		if (!span) continue;
		spans.push(span);
		if (span.isOpen) break;
		HEADER_NAME.lastIndex = Math.max(span.end, nameEnd);
	}
	return spans;
}
