import {
	closesAt,
	type CredentialSpan,
	QUOTE,
	quoteAt,
	readQuotes,
	readValue,
	WORD_START,
} from './quotedText.ts';

// The password in `curl -u name:<password>`. Other programs have a `-u` of their own, so it only
// counts between the word `curl` and the end of its command.

const OPTION = String.raw`(?<=[\s"'])(?:-[A-Za-z]{0,8}?[uU][\s=]*|--(?:proxy-)?user[\s=]+)`;
const NAME = String.raw`(?:(?<opener>${QUOTE})[^:\r\n"']{0,256}(?:${QUOTE})?|[^\s:"']{0,256})`;
/**
 * What matters in a command: its name, the option with a user's name, a quote, and what ends it. A
 * line break written as `\n` doesn't end it, since a Windows path can hold one.
 */
const EVENTS = new RegExp(
	String.raw`(?<curl>${WORD_START}curl(?:\.exe)?(?=["']?\s))|(?<user>${OPTION}${NAME}:)` +
		String.raw`|(?<quote>${QUOTE})|(?<end>(?<![\\\r])\r?\n|(?<=\s)[|;&]|[|;&](?=[\s|&]))`,
	'g',
);
/** A quote that opens a part of the command. One after a word, as in `isn't`, doesn't. */
const OPENS = new RegExp(String.raw`(?:(?<![A-Za-z0-9\\])|(?<=\s-{1,2}[\w-]{1,20}))${QUOTE}`, 'y');
/** The option at the end of a text, before the colon after the name has arrived. */
const UNFINISHED = new RegExp(
	`${OPTION}(?:${QUOTE}[^:\\r\\n"']{0,256}(?:${QUOTE})?|[^\\s:"']{0,256})$`,
);
const UNFINISHED_LENGTH = 400;

interface CurlScan {
	/** A short text that leaves a reader in the same command, or an empty string outside of one. */
	lead: string;
	spans: CredentialSpan[];
}

type Quoted = ReturnType<typeof readQuotes>;

/** Read on where a quote closed: a shell joins quoted parts that touch, as in `'a'"b"`. */
function readTouching(text: string, after: number): Quoted | undefined {
	const next = quoteAt(text, after);
	if (!next) return closesAt(text, after) ? undefined : { at: after, open: '' };
	const isLast = /^[\s,;:)}\]]?$/.test(text.charAt(after + next.length));
	return isLast ? undefined : readQuotes(text, after, '');
}

interface ShellPart {
	end: number;
	isOpen: boolean;
	next: Quoted | undefined;
}

/** Read one quoted or plain part of a password, and find the part that touches it. */
function readShellPart(text: string, { at, open }: Quoted): ShellPart {
	const { end, stop } = readValue(text, at, open, open ? 'line' : 'word');
	if (stop !== 'quote' || !open) return { end, isOpen: stop === 'end', next: undefined };
	const after = end + open.length;
	const isOpen = after === text.length;
	return { end, isOpen, next: isOpen ? undefined : readTouching(text, after) };
}

function readPassword(text: string, start: number, colon: number, quote: string): CredentialSpan {
	const first = readQuotes(text, colon, quote);
	let { open } = first;
	let { end, isOpen, next } = readShellPart(text, first);
	while (next) {
		({ open } = next);
		({ end, isOpen, next } = readShellPart(text, next));
	}
	return {
		end,
		from: first.at,
		isOpen,
		lead: `-u ${open}x:x/`,
		shown: text.slice(start, first.at),
		start,
	};
}

/** The quote the name was opened with, unless one closed it before the colon. */
function userQuote(event: RegExpExecArray): string {
	const quote = event.groups?.opener ?? '';
	return quote && !event[0].endsWith(`${quote}:`) ? quote : '';
}

/** The quote that is open after this one. */
function openAfter(text: string, at: number, quote: string, open: string): string {
	if (open) return open === quote ? '' : open;
	OPENS.lastIndex = at;
	return OPENS.test(text) ? quote : '';
}

/** An option for the user whose name may still be arriving at the end of the text. */
function findUnfinished(text: string, last: CredentialSpan | undefined): CredentialSpan[] {
	if (last?.isOpen) return [];
	const from = Math.max(0, text.length - UNFINISHED_LENGTH);
	const option = UNFINISHED.exec(text.slice(from));
	if (!option) return [];
	const start = from + option.index;
	const { length } = text;
	return [{ end: length, from: length, isOpen: true, lead: '', shown: text.slice(start), start }];
}

function isUser(event: RegExpExecArray): boolean {
	return event.groups?.user !== undefined;
}

interface Command {
	isRunning: boolean;
	/** The quote that is open in the command. */
	open: string;
}

/** What a part of the text other than the user does to the command it stands in. */
function follow(text: string, event: RegExpExecArray, command: Command): Command {
	const { curl, end, quote } = event.groups ?? {};
	if (curl) return { ...command, isRunning: true };
	if (!command.isRunning) return command;
	if (quote) return { ...command, open: openAfter(text, event.index, quote, command.open) };
	return end && !command.open ? { isRunning: false, open: '' } : command;
}

/** The passwords given to curl in a text, in order, and whether a command goes on at its end. */
export function scanCurl(text: string): CurlScan {
	const spans: CredentialSpan[] = [];
	if (!text.includes('curl')) return { lead: '', spans };
	let command: Command = { isRunning: false, open: '' };
	EVENTS.lastIndex = 0;
	for (let event = EVENTS.exec(text); event; event = EVENTS.exec(text)) {
		command = follow(text, event, command);
		if (!command.isRunning || !isUser(event)) continue;
		const span = readPassword(text, event.index, EVENTS.lastIndex, userQuote(event));
		spans.push(span);
		EVENTS.lastIndex = Math.max(span.end, EVENTS.lastIndex);
	}
	if (!command.isRunning) return { lead: '', spans };
	const lead = command.open ? `curl ${command.open} ` : 'curl ';
	return { lead, spans: [...spans, ...findUnfinished(text, spans.at(-1))] };
}
