import { WORD_START } from './quotedText.ts';

export const SECRET_REDACTED = '[REDACTED]';

interface SecretRule {
	readonly pattern: RegExp;
	readonly replacement: string;
}

export const SECRET_NAME = String.raw`(?:api[_-]?key|auth[_-]?token|bot[_-]?token|access[_-]?token|refresh[_-]?token|authorization|private[_-]?key|secret|token|passphrase|password|passwd|pwd)`;
const SECRET_KEY = String.raw`(?:[a-z][a-z0-9]*[_-])*${SECRET_NAME}`;
// In running text a match can start at any part of a longer name, so a bound loses nothing, and a long
// `a-a-a-...` is read once and not again from each of its parts.
const SECRET_KEY_END = String.raw`(?:[a-z][a-z0-9]*[_-]){0,8}${SECRET_NAME}`;
/** Where a name starts inside one in camel case, as `Secret` in `clientSecret`. */
const CAMEL_START = String.raw`(?-i:(?<=[a-z0-9])(?=[A-Z]))`;
export const SECRET_FIELD = new RegExp(
	`^(?:${SECRET_KEY}|[a-z][\\w-]*${CAMEL_START}${SECRET_NAME})$`,
	'i',
);
/** A word also starts after a line break or a tab written as `\n`, `\r` or `\t`. */
const START = String.raw`(?:\b|(?<=\\[nrt]))`;
/** The name of a secret, or only its end where a word in camel case leads up to it. */
const KEY = String.raw`(?:${START}${SECRET_KEY_END}|${CAMEL_START}${SECRET_NAME})`;
const SIGN = String.raw`\\*["']?\s*[:=]\s*\\*["']?`;
const VALUE = String.raw`[^\s"'\\,;&]+`;
/**
 * A value in quotes, with the quote that opens it: up to the same one, or to the end of the line.
 * A quote before a space or a sign closes another text, as in `log("token:", x)`.
 */
export const QUOTED_VALUE = String.raw`(?<quote>\\{0,15}["'])(?![\s,;:)}\]>|&\\"'])(?:(?!(?<!\\)\k<quote>)[^\r\n])+`;
/** A secret's name or a cookie's field in JSON, and the sign before a value in quotes. */
export const QUOTED_LEAD = String.raw`(?:${KEY}\\*["']?\s*[:=]|${START}(?:set-)?cookie\\*["']\s*:)\s*`;
/**
 * What follows when a value is itself the name of the next secret, as in `Bearer` without a token
 * and `x-api-key: <value>` below it. The name is hidden, so the value after it has to be, too.
 */
const NEXT_VALUES = `(?:${[
	String.raw`(?<=(?i:${SECRET_NAME}))${SIGN}${VALUE}`,
	String.raw`(?<=(?i:${SECRET_NAME})[:=])\s*\\*["']?${VALUE}`,
	String.raw`(?<=Bearer)\s+[A-Za-z0-9._~+/=-]+`,
	String.raw`(?:(?<=(?i:cookie)):|(?<=(?i:cookie:)))\s*[^\r\n"\\]+`,
].join('|')})*`;
/** Also a net for an `authorization` in which authorizationHeader.ts found no value. */
const ASSIGNMENT = String.raw`(${KEY})(${SIGN})${VALUE}${NEXT_VALUES}`;

// Every prefix rule is left-anchored on a word boundary. Without it a prefix matches mid-word and
// eats real content: `sk-` alone redacted the tail of feature directories named
// `...-mask-sensitive-paths-...` (`ma|sk-sensitive-paths...`) in 100+ archived iteration logs.
// A genuine credential is always preceded by a non-word character — `=`, `:`, a quote, or space —
// so the boundary costs no coverage.
// A word also starts after a line break or a tab written as `\n`, `\r` or `\t`: see `startingAWord`.
export const SECRET_RULES: readonly SecretRule[] = [
	{ pattern: /\bsk-[A-Za-z0-9_-]{16,}/g, replacement: SECRET_REDACTED },
	// A word that ends in `Bearer` leads on to the next one, as in `Bearer Bearer <token>`.
	{
		pattern: new RegExp(
			String.raw`Bearer\s+(?:[A-Za-z0-9._~+/=-]*Bearer\s+)*[A-Za-z0-9._~+/=-]+${NEXT_VALUES}`,
			'g',
		),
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
	{
		pattern: new RegExp(String.raw`${WORD_START}eyJ[\w-]{8,}\.eyJ[\w-]{8,}(?:\.[\w-]*)?`, 'g'),
		replacement: SECRET_REDACTED,
	},
	// The password in a URL's userinfo, any scheme: `scheme://user:<password>@host`. The scheme,
	// the user and the host stay readable. A password cannot contain `/`, which is what keeps a
	// port (`://host:8080/a@b`) from matching. The match starts after the scheme, or a long `a-a-a-...`
	// would be read again from each of its parts. A `git@host:path` remote has no `://` at all. Two
	// database passwords sat in retained run transcripts for a week because this rule was missing.
	{
		pattern: /(:\/\/[^\s:/@"'\\]+:)[^\s@"'\\/]+(?=@)/gi,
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
		pattern: new RegExp(`(${QUOTED_LEAD})${QUOTED_VALUE}`, 'gi'),
		replacement: `$1$2${SECRET_REDACTED}`,
	},
	{
		pattern: new RegExp(ASSIGNMENT, 'gi'),
		replacement: `$1$2${SECRET_REDACTED}`,
	},
].map(startingAWord);

/** In `\ntoken=...` the `n` belongs to the line break, but `\b` counts it as a part of the name. */
function startingAWord({ pattern, replacement }: SecretRule): SecretRule {
	const source = pattern.source.replace(/^\\b/, () => String.raw`(?:\b|(?<=\\[nrt]))`);
	return { pattern: new RegExp(source, pattern.flags), replacement };
}
