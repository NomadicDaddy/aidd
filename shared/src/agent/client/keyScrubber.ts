import { scrubSecrets, SECRET_REDACTED } from '../../lib/secretScrubber.ts';

/** What stands in for provider text that holds the key in a form that can't be cut out cleanly. */
export const PROVIDER_TEXT_WITHHELD = '[provider text withheld: it held the API key]';

/** Each pass undoes one level of escaping. Text nested deeper than this is withheld. */
const MAX_UNESCAPE_PASSES = 8;

function unescapeOnce(text: string): string {
	return text.replace(
		/\\(?:u([0-9a-f]{4})|(["\\/]))/gi,
		(_match, hex?: string, plain?: string) =>
			hex === undefined ? (plain ?? '') : String.fromCharCode(Number.parseInt(hex, 16)),
	);
}

/** Whether undoing JSON escapes, which may be nested, brings the key out of the text. */
function hidesKey(text: string, apiKey: string): boolean {
	let current = text;
	for (let pass = 0; pass < MAX_UNESCAPE_PASSES; pass++) {
		const next = unescapeOnce(current);
		if (next === current) return false;
		if (next.includes(apiKey)) return true;
		current = next;
	}
	return true;
}

/** The text without the key, or undefined when an escaped form of it is left. */
function withoutKey(text: string, apiKey: string): string | undefined {
	const redacted = text.replaceAll(apiKey, SECRET_REDACTED);
	return hidesKey(redacted, apiKey) ? undefined : scrubSecrets(redacted);
}

/** A JSON body with the key taken out of its decoded values, or undefined when it can't be. */
function decodedWithoutKey(body: string, apiKey: string): string | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		return undefined;
	}
	const clean = JSON.stringify(parsed, (_name, value: unknown) =>
		typeof value === 'string' ? (withoutKey(value, apiKey) ?? PROVIDER_TEXT_WITHHELD) : value,
	);
	return withoutKey(clean, apiKey);
}

/**
 * A scrubber for provider text shown to a person: it removes one key as well as anything
 * key-shaped. A JSON reply can quote the key escaped, so when a plain search isn't enough the
 * values are decoded and searched, and text that still holds the key is withheld whole. Decide
 * what a reply means from the original text, since the key may match a part of it that matters.
 * @param apiKey The key the client sends, if it has one.
 * @returns The scrubber.
 */
export function keyScrubber(apiKey: string | undefined): (text: string) => string {
	if (!apiKey) return scrubSecrets;
	return (text) =>
		withoutKey(text, apiKey) ?? decodedWithoutKey(text, apiKey) ?? PROVIDER_TEXT_WITHHELD;
}
