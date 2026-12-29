export const SECRET_REDACTED = '[REDACTED]';

interface SecretRule {
	readonly pattern: RegExp;
	readonly replacement: string;
}

const SECRET_NAME = String.raw`(?:api[_-]?key|auth[_-]?token|bot[_-]?token|access[_-]?token|refresh[_-]?token|authorization|secret|token|password|passwd|pwd)`;
const SECRET_KEY = String.raw`(?:[a-z][a-z0-9]*[_-])*${SECRET_NAME}`;
const SECRET_FIELD = new RegExp(`^${SECRET_KEY}$`, 'i');
const ASSIGNMENT = String.raw`\b(${SECRET_KEY})(\\*["']?\s*[:=]\s*\\*["']?)([^\s"'\\,;&]+)`;

// The value of an Authorization header ends at the quote that closes it, so the text after it stays.
// A quote written inside JSON has backslashes before it, and only one with as many closes it.
const QUOTE = String.raw`\\{0,15}["']`;
// A few backslashes at the end of the text are left out of a value: in a stream, the quote they
// belong to may still arrive. More than a quote can have are part of the value, or a stream would
// hold them without limit.
const LAST_BACKSLASHES = String.raw`(?<!\\)\\{1,15}$`;
// A line break written inside JSON ends a value too: a header never goes past its line.
const LINE_BREAK = String.raw`(?<!\\)\\{1,15}[rn]`;
const QUOTED_VALUE = String.raw`(?:(?!(?<!\\)\1|${LINE_BREAK}|${LAST_BACKSLASHES})\S)+`;
// No quote opens the value here, so what follows a quote decides whether it closes the text around
// it. A part such as `sig="..."` belongs to the value.
const CLOSES = String.raw`(?:[\s,;:)}\]>|&\\"'\x60]|$)`;
const OPEN_VALUE = String.raw`(?:=(${QUOTE})(?!${CLOSES})${QUOTED_VALUE}\1|(?!${QUOTE}${CLOSES}|${LINE_BREAK}|${LAST_BACKSLASHES})\S)+`;

// Every prefix rule is left-anchored on a word boundary. Without it a prefix matches mid-word and
// eats real content: `sk-` alone redacted the tail of feature directories named
// `...-mask-sensitive-paths-...` (`ma|sk-sensitive-paths...`) in 100+ archived iteration logs.
// A genuine credential is always preceded by a non-word character — `=`, `:`, a quote, or space —
// so the boundary costs no coverage.
const SECRET_RULES: readonly SecretRule[] = [
	{ pattern: /\bsk-[A-Za-z0-9_-]{16,}/g, replacement: SECRET_REDACTED },
	{ pattern: /Bearer\s+[A-Za-z0-9._~+/=-]+/g, replacement: SECRET_REDACTED },
	// A header in quotes, then a value in quotes, then any other. The opening quote is part of the
	// match, so a stream doesn't send it before the value it belongs to.
	{
		pattern: new RegExp(`(${QUOTE})Authorization:\\s*${QUOTED_VALUE}`, 'g'),
		replacement: `$1${SECRET_REDACTED}`,
	},
	{
		pattern: new RegExp(`(?<!["'])Authorization:\\s*(${QUOTE})${QUOTED_VALUE}`, 'g'),
		replacement: `$1${SECRET_REDACTED}`,
	},
	// A shell joins quoted parts that touch, so in `"Authorization: "'<value>'` the quote after the name
	// doesn't end the header.
	{
		pattern: new RegExp(`Authorization:\\s*${QUOTE}(${QUOTE})${QUOTED_VALUE}`, 'g'),
		replacement: `$1${SECRET_REDACTED}`,
	},
	{
		pattern: new RegExp(`Authorization:\\s*${OPEN_VALUE}`, 'g'),
		replacement: SECRET_REDACTED,
	},
	{ pattern: /\bAKIA[0-9A-Z]{16}/g, replacement: SECRET_REDACTED },
	{ pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, replacement: SECRET_REDACTED },
	{ pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}/g, replacement: SECRET_REDACTED },
	{ pattern: /\bAIza[A-Za-z0-9_-]{20,}/g, replacement: SECRET_REDACTED },
	{ pattern: /\bxai-[A-Za-z0-9_-]{20,}/g, replacement: SECRET_REDACTED },
	// Slack: bot, user, app-level and rotating tokens.
	{ pattern: /\b(?:xox[a-z]|xapp)-[A-Za-z0-9-]{10,}/g, replacement: SECRET_REDACTED },
	// GitLab: personal, deploy, runner, CI job, trigger and the other `gl...-` tokens. The newer
	// ones carry two more parts after dots.
	{
		pattern:
			/\bgl(?:agent|cbt|dt|ffct|ft|imt|oas|pat|ptt|rt|rtr|soat|wt)-[\w-]{20,}(?:\.[\w-]+)*/g,
		replacement: SECRET_REDACTED,
	},
	{ pattern: /\bnpm_[A-Za-z0-9]{30,}/g, replacement: SECRET_REDACTED },
	// Google OAuth: access token, refresh token and client secret.
	{
		pattern: /\b(?:ya29\.[\w.-]{20,}|1\/\/0[\w-]{30,}|GOCSPX-[\w-]{20,})/g,
		replacement: SECRET_REDACTED,
	},
	// A JWT: header and payload are both base64 of JSON, which starts with `eyJ`. The signature is
	// optional, so a token still arriving in a stream is recognized before it is complete.
	// The lookbehind allows one start per run of characters, which keeps long input fast.
	{ pattern: /(?<![\w-])eyJ[\w-]{8,}\.eyJ[\w-]{8,}(?:\.[\w-]*)?/g, replacement: SECRET_REDACTED },
	// The password in a URL's userinfo, any scheme: `scheme://user:<password>@host`. The scheme,
	// the user and the host stay readable. A password cannot contain `/`, which is what keeps a
	// port (`://host:8080/a@b`) from matching; a `git@host:path` remote has no `://` at all. Two
	// database passwords sat in retained run transcripts for a week because this rule was missing.
	{
		pattern: /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@"'\\]+:)[^\s@"'\\/]+(?=@)/gi,
		replacement: `$1${SECRET_REDACTED}`,
	},
	// A bare `key` query parameter. The assignment rule below already covers `token=`,
	// `api_key=` and `access_token=`; `key` alone is too common a word to add to it.
	{ pattern: /([?&]key=)[^\s&#"'\\]+/gi, replacement: `$1${SECRET_REDACTED}` },
	// A flag whose value follows a space: `--api-key <value>`. The flag name must be a secret key
	// in full, so `--max-tokens 100` and `--token-budget 5000` are left alone.
	{
		pattern: new RegExp(
			String.raw`(--${SECRET_KEY})(?![\w-])(\s+)[^\s"'\\,;&-][^\s"'\\,;&]*`,
			'gi',
		),
		replacement: `$1$2${SECRET_REDACTED}`,
	},
	// A cookie header carries its session in the rest of the line. Stopping at a quote or a
	// backslash keeps the match inside a JSON string, so a transcript line stays parseable.
	{
		pattern: /\b((?:Set-)?Cookie:\s*)[^\r\n"\\]+/gi,
		replacement: `$1${SECRET_REDACTED}`,
	},
	{
		pattern: /\bapi\.telegram\.org\/bot[^\s/"'\\]+/gi,
		replacement: `api.telegram.org/bot${SECRET_REDACTED}`,
	},
	{
		pattern: new RegExp(ASSIGNMENT, 'gi'),
		replacement: `$1$2${SECRET_REDACTED}`,
	},
];

export function scrubSecrets(value: string): string {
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
	let scrubbed = value;
	for (const rule of SECRET_RULES) {
		scrubbed = scrubbed.replace(rule.pattern, rule.replacement);
	}
	return scrubbed;
}

/** Redact credential fields at every depth without mutating the source payload. */
export function scrubSecretFields(value: unknown): unknown {
	if (typeof value === 'string') return scrubSecrets(value);
	if (Array.isArray(value)) return value.map(scrubSecretFields);
	if (value !== null && typeof value === 'object') {
		return Object.fromEntries(
			Object.entries(value).map(([key, entry]: [string, unknown]) => [
				key,
				SECRET_FIELD.test(key) ? SECRET_REDACTED : scrubSecretFields(entry),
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
const LEADS_TO_SECRET = new RegExp(`(?:^|Bearer|${SECRET_NAME})[\\\\"':=]*$`, 'i');
/** Enough of a word's end for the test above. */
const WORD_END_LENGTH = 64;
/** A cookie header that hasn't ended: it goes on past spaces to the end of its line. */
const OPEN_COOKIE = /(?:Set-)?Cookie:?[^\r\n"\\]*$/i;
/** The backslashes a header's value stops before, since a quote may still follow them. */
const QUOTE_ESCAPES_MAX = 15;

// A JWT whose payload hasn't arrived far enough for its rule above. A header with a certificate in it
// can outgrow STREAM_HOLD_MAX; once its start is out, no rule would recognize the rest.
const UNFINISHED_JWT = /(?<![\w-])eyJ[\w-]{8,}(?:\.[\w-]*)?$/;

/** What ends a value that is still arriving after its start was redacted. */
const VALUE_REST = /^[^\s"'\\,;&]+/;
/** A cookie header goes on to the end of its line, past every semicolon. */
const COOKIE_REST = /^[^\r\n"\\]+/;
const COOKIE_START = /^(?:Set-)?Cookie:/i;

/**
 * Where text can be cut at or before `cut` without splitting a finished secret: one that reaches
 * `cut` stays held as a whole, and so does the character after it, because the rule for a password
 * in a URL needs its `@`. It isn't sent early instead, since what follows can belong to a second
 * secret, as in `Authorization: Bearer <token>`. Where one secret ends and the next begins, no `@`
 * follows, so the cut can go there: a long run of secrets without a gap isn't held as a whole.
 */
function cutBeforeSecrets(text: string, cut: number): number {
	const matches = SECRET_RULES.flatMap((rule) => [...text.matchAll(rule.pattern)]);
	let start = cut;
	for (const match of matches.sort((x, y) => y.index - x.index)) {
		const end = match.index + match[0].length;
		if (match.index < start && (end > start || (end === start && start === cut))) {
			start = match.index;
		}
	}
	return start;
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
	/** Set while the rest of a redacted secret is still arriving: the characters that belong to it. */
	private rest: RegExp | undefined;

	/** Append streamed text; returns the scrubbed portion that is safe to emit now. */
	write(chunk: string): string {
		if (this.rest) {
			chunk = chunk.replace(this.rest, '');
			if (chunk.length === 0) return '';
			this.rest = undefined;
		}
		this.pending += chunk;
		const held = holdFrom(this.pending);
		if (held <= 0) return '';
		const isOutgrown = held === this.pending.length - STREAM_HOLD_MAX;
		const redacted = isOutgrown ? this.redactOutgrown(held) : undefined;
		if (redacted !== undefined) {
			this.pending = '';
			return redacted;
		}
		const cut = cutBeforeSecrets(this.pending, held);
		if (cut === 0) return '';
		const out = scrubSecrets(this.pending.slice(0, cut));
		this.pending = this.pending.slice(cut);
		return out;
	}

	/** The scrubbed text when a secret longer than a stream holds is still arriving, else undefined. */
	private redactOutgrown(cut: number): string | undefined {
		const text = this.pending;
		const arriving = SECRET_RULES.flatMap((rule) => [...text.matchAll(rule.pattern)]).filter(
			(match) =>
				match.index < cut &&
				match.index + match[0].length >= text.length - QUOTE_ESCAPES_MAX,
		);
		if (arriving.length > 0) {
			const isCookie = arriving.some((match) => COOKIE_START.test(match[0]));
			this.rest = isCookie ? COOKIE_REST : VALUE_REST;
			// Another rule may end the secret earlier, so nothing after its start is sent.
			const from = Math.min(...arriving.map((match) => match.index));
			return scrubSecrets(text.slice(0, from)) + SECRET_REDACTED;
		}
		const jwtStart = text.search(UNFINISHED_JWT);
		if (jwtStart === -1 || jwtStart >= cut) return undefined;
		this.rest = VALUE_REST;
		return scrubSecrets(text.slice(0, jwtStart)) + SECRET_REDACTED;
	}

	/** Stream ended (or a complete line follows): scrub and release everything still held. */
	flush(): string {
		this.rest = undefined;
		if (this.pending.length === 0) return '';
		const out = scrubSecrets(this.pending);
		this.pending = '';
		return out;
	}
}
