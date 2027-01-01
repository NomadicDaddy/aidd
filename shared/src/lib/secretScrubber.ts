import { findAuthorizationHeaders } from './authorizationHeader.ts';
import { scanCurl } from './curlUser.ts';
import { endOverNextSecret } from './nextSecret.ts';
import { findQuotedSecrets } from './quotedSecret.ts';
import { type CredentialSpan, WORD_START } from './quotedText.ts';
import { SECRET_FIELD, SECRET_NAME, SECRET_REDACTED, SECRET_RULES } from './secretRules.ts';

export { SECRET_REDACTED };

/** Enough of an entry's end for a header's name and a scheme. */
const HEADER_END_LENGTH = 64;

/**
 * Add a credential to those found before it. One that starts inside the last of them has its own
 * name hidden there, so the two go as one.
 */
function addCredential(found: CredentialSpan[], text: string, span: CredentialSpan): void {
	const last = found.at(-1);
	if (!last || span.start >= last.end) {
		found.push({ ...span, end: endOverNextSecret(text, span) });
		return;
	}
	const isCovered = last.isOpen || (!span.isOpen && span.end <= last.end);
	if (isCovered) return;
	last.end = endOverNextSecret(text, span);
	last.isOpen = span.isOpen;
	last.lead = span.lead;
}

/**
 * The credentials no rule can describe: in an Authorization header, in the user given to curl, and
 * in quotes. An open one at the end can still be arriving.
 */
function findCredentials(text: string): CredentialSpan[] {
	const spans = [
		...findAuthorizationHeaders(text),
		...scanCurl(text).spans,
		...findQuotedSecrets(text),
	];
	const found: CredentialSpan[] = [];
	for (const span of spans.sort((x, y) => x.start - y.start)) addCredential(found, text, span);
	return found;
}

/** Put the mark in the place of each credential that was found. */
function hideCredentials(text: string, credentials: readonly CredentialSpan[]): string {
	let out = '';
	let at = 0;
	for (const { end, from, shown, start } of credentials) {
		if (from === end) continue;
		out += text.slice(at, start) + shown + SECRET_REDACTED;
		at = end;
	}
	return out + text.slice(at);
}

export function scrubSecrets(value: string): string {
	return scrubText(value, findCredentials);
}

function scrubText(value: string, find: (text: string) => readonly CredentialSpan[]): string {
	// Decode complete JSON envelopes before inspecting their values. This also unwraps JSON
	// serialized inside tool output without damaging quotes or escaped credential characters.
	if (/^\s*[{[]/.test(value)) {
		try {
			const parsed: unknown = JSON.parse(value);
			const cleaned = scrubSecretFields(parsed);
			const json = JSON.stringify(cleaned);
			if (json === JSON.stringify(parsed)) return value;
			// The line break after a line of JSON isn't part of the JSON.
			return value.replace(value.trim(), () => json);
		} catch {
			// Narration and partial JSON still need the text rules below.
		}
	}
	let scrubbed = hideCredentials(value, find(value));
	for (const rule of SECRET_RULES) {
		scrubbed = scrubbed.replace(rule.pattern, rule.replacement);
	}
	return scrubbed;
}

/** An entry of a list can be the value of a header the entry before it names, as in `-H`. */
function scrubEntry(entry: unknown, index: number, list: unknown[]): unknown {
	const before: unknown = list[index - 1];
	if (typeof entry !== 'string' || typeof before !== 'string') return scrubSecretFields(entry);
	if (!/authorization/i.test(before.slice(-HEADER_END_LENGTH))) return scrubSecrets(entry);
	const name = `${JSON.stringify(before)},`;
	const pair = `${name}${JSON.stringify(entry)}]`;
	const span = findCredentials(pair).find(({ end }) => end > name.length);
	if (!span || span.start >= name.length) return scrubSecrets(entry);
	return hideInEntry(pair, name.length + 1, span);
}

/** Hide a credential in the last entry of a written list, and return that entry. */
function hideInEntry(pair: string, start: number, { end, from }: CredentialSpan): string {
	// The value can't go past its entry, even where a backslash at its end hides the closing quote.
	const rest = pair.slice(Math.min(end, pair.length - 2), -1);
	const entry = `"${pair.slice(start, Math.max(from, start))}${SECRET_REDACTED}${rest}`;
	try {
		return scrubSecrets(JSON.parse(entry) as string);
	} catch {
		// The cut split an escape. A log call must never fail over that, so the whole entry goes.
		return SECRET_REDACTED;
	}
}

const COOKIE_FIELD = /^(?:set-)?cookie$/i;

function isSecretField(key: string): boolean {
	return SECRET_FIELD.test(key) || COOKIE_FIELD.test(key);
}

/** Redact credential fields at every depth without mutating the source payload. */
export function scrubSecretFields(value: unknown): unknown {
	if (typeof value === 'string') return scrubSecrets(value);
	if (Array.isArray(value)) return value.map(scrubEntry);
	if (value !== null && typeof value === 'object') {
		return Object.fromEntries(
			Object.entries(value).map(([key, entry]: [string, unknown]) => [
				key,
				isSecretField(key) ? SECRET_REDACTED : scrubSecretFields(entry),
			]),
		);
	}
	return value;
}

// The longest text a stream holds back. It only matters for text without a space, since anything else
// goes out earlier. Beyond it a secret that is still arriving is redacted, and the rest of its value
// is dropped until the character that ends it.
const STREAM_HOLD_MAX = 16_384;

// The end of a word after which a secret can follow a space: every rule matches one run of characters
// without a space, except that spaces can stand between one of these and its value. A run of quotes
// and signs alone counts too, for `token = "..."`. Keep in step with SECRET_RULES.
const LEADS_TO_SECRET = new RegExp(`(?:^|Bearer|Cookie|${SECRET_NAME})[\\\\"':=]*$`, 'i');
/** Enough of a word's end for the test above. */
const WORD_END_LENGTH = 64;
/** A cookie header that hasn't ended: it goes on past spaces to the end of its line. */
const OPEN_COOKIE = /(?:Set-)?Cookie:?[^\r\n"\\]*$/i;

// A JWT whose payload hasn't arrived far enough for its rule above. A header with a certificate in it
// can outgrow STREAM_HOLD_MAX; once its start is out, no rule would recognize the rest.
const UNFINISHED_JWT = new RegExp(String.raw`${WORD_START}eyJ[\w-]{8,}(?:\.[\w-]*)?$`);

/** What ends a value that is still arriving after its start was redacted. */
const VALUE_REST = /^[^\s"'\\,;&]+/;
/** A cookie header goes on to the end of its line, past every semicolon. */
const COOKIE_REST = /^[^\r\n"\\]+/;
const COOKIE_START = /^(?:Set-)?Cookie:/i;

interface Place {
	end: number;
	start: number;
}

/** What the rules match in a text. */
function findMatches(text: string): Place[] {
	return SECRET_RULES.flatMap(({ pattern }) =>
		[...text.matchAll(pattern)].map(({ 0: match, index }) => ({
			end: index + match.length,
			start: index,
		})),
	);
}

/**
 * Where text can be cut at or before `cut` without splitting a finished secret: one that reaches
 * `cut` stays held as a whole, and so does the character after it, because the rule for a password
 * in a URL needs its `@`. It isn't sent early instead, since what follows can belong to a second
 * secret, as in `Authorization: Bearer <token>`. Where one secret ends and the next begins, no `@`
 * follows, so the cut can go there: a long run of secrets without a gap isn't held as a whole.
 */
function cutBeforeSecrets(secrets: readonly Place[], cut: number): number {
	let from = cut;
	for (const { end, start } of [...secrets].sort((x, y) => y.start - x.start)) {
		if (start < from && (end > from || (end === from && from === cut))) from = start;
	}
	return from;
}

/**
 * Where the text to hold back starts: at the last word, and before it at every word that can lead to
 * a secret in what follows. Whatever stands before that can be scrubbed by itself.
 */
function holdFrom(text: string): number {
	const tail = text.slice(-STREAM_HOLD_MAX);
	let start = OPEN_COOKIE.exec(tail)?.index ?? tail.length;
	for (const word of [...tail.slice(0, start).matchAll(/\S+/g)].reverse()) {
		const isTouching = word.index + word[0].length === start;
		if (!isTouching && !LEADS_TO_SECRET.test(word[0].slice(-WORD_END_LENGTH))) break;
		start = word.index;
	}
	return text.length - tail.length + start;
}

/**
 * Stateful scrubber for incrementally streamed text (live run-console chunks). Scrubbing each
 * chunk independently misses a secret split across a chunk boundary — neither half matches any
 * rule — so this buffers the smallest suffix that could still become a match and only emits
 * text once no rule can span the cut. `flush()` releases (and scrubs) whatever is still held.
 */
export class StreamingSecretScrubber {
	private pending = '';
	/** What a reader has to know of the text already sent: a command or a credential that goes on. */
	private lead = '';
	/** Set while the rest of a redacted secret is still arriving: the characters that belong to it. */
	private rest: RegExp | undefined;

	/** Append streamed text; returns the scrubbed portion that is safe to emit now. */
	write(chunk: string): string {
		const arrived = this.rest ? chunk.replace(this.rest, '') : chunk;
		if (arrived.length === 0) return '';
		this.rest = undefined;
		this.pending += arrived;
		const text = this.lead + this.pending;
		const credentials = findCredentials(text);
		const open = credentials.find(({ isOpen }) => isOpen);
		const limit = text.length - STREAM_HOLD_MAX;
		if (open && open.start < limit && open.end > open.from)
			return this.sendUpTo(text, open.start, credentials, open);
		const start = open ? Math.max(open.start, limit) : text.length;
		return this.sendFinished(text, Math.min(holdFrom(text), start), credentials);
	}

	/** Send what stands before `held`, except for a secret that reaches it. */
	private sendFinished(
		text: string,
		held: number,
		credentials: readonly CredentialSpan[],
	): string {
		if (held <= this.lead.length) return '';
		const matches = findMatches(text);
		const isOutgrown = held === text.length - STREAM_HOLD_MAX;
		const from = isOutgrown ? this.findOutgrown(text, held, matches) : undefined;
		if (from !== undefined) {
			const out = this.sendUpTo(text, from, credentials) + SECRET_REDACTED;
			this.pending = '';
			return out;
		}
		const cut = cutBeforeSecrets([...matches, ...credentials], held);
		return cut <= this.lead.length ? '' : this.sendUpTo(text, cut, credentials);
	}

	/** Send what stands before `cut`, and the mark for a credential that goes on after it. */
	private sendUpTo(
		text: string,
		cut: number,
		credentials: readonly CredentialSpan[],
		credential?: CredentialSpan,
	): string {
		const before = text.slice(0, cut);
		// Found in the whole text, since what follows a credential can decide where it ends.
		const found = credentials.filter(({ end }) => end <= cut);
		const out =
			scrubText(before, () => found) + (credential ? credential.shown + SECRET_REDACTED : '');
		const sent = scrubSecrets(this.lead);
		this.pending = text.slice(credential?.end ?? cut);
		this.lead = scanCurl(before).lead + (credential?.lead ?? '');
		return out.slice(sent.length);
	}

	/** Where a secret longer than a stream holds starts, if one is arriving. Its rest is dropped. */
	private findOutgrown(text: string, cut: number, matches: Place[]): number | undefined {
		const arriving = matches.filter(({ end, start }) => start < cut && end === text.length);
		if (arriving.length > 0) {
			const isCookie = arriving.some(({ start }) =>
				COOKIE_START.test(text.slice(start, start + WORD_END_LENGTH)),
			);
			this.rest = isCookie ? COOKIE_REST : VALUE_REST;
			// Another rule may end the secret earlier, so nothing after its start is sent.
			return Math.min(...arriving.map(({ start }) => start));
		}
		const jwtStart = text.search(UNFINISHED_JWT);
		if (jwtStart === -1 || jwtStart >= cut) return undefined;
		this.rest = VALUE_REST;
		return jwtStart;
	}

	/** Stream ended (or a complete line follows): scrub and release everything still held. */
	flush(): string {
		this.rest = undefined;
		const sent = scrubSecrets(this.lead);
		const out = scrubSecrets(this.lead + this.pending).slice(sent.length);
		this.pending = '';
		this.lead = '';
		return out;
	}
}
