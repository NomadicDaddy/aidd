import { scrubSecrets, SECRET_REDACTED } from '../../lib/secretScrubber.ts';

/** One key character as it may appear in provider text: itself, or in either JSON escape. */
function characterPattern(character: string): string {
	const literal = character.replace(/[\\^$.*+?()[\]{}|/-]/, '\\$&');
	const code = character.charCodeAt(0).toString(16).padStart(4, '0');
	const unicode = code.replace(/[a-f]/g, (digit) => `[${digit}${digit.toUpperCase()}]`);
	// Text escaped more than once carries a run of backslashes. The run is bounded so that a long one
	// in a hostile reply can't make the match slow.
	return character === '\\'
		? `(?:\\\\{1,8}u${unicode}|\\\\{1,8})`
		: `\\\\{0,8}(?:${literal}|u${unicode})`;
}

/**
 * A scrubber that removes one key from provider text as well as anything key-shaped. A reply can
 * quote the key inside JSON, where a quote, slash or backslash in it is written escaped, so each
 * character is matched in every form JSON allows. That also covers a reply too broken to parse.
 * @param apiKey The key the client sends, if it has one.
 * @returns The scrubber.
 */
export function keyScrubber(apiKey: string | undefined): (text: string) => string {
	if (!apiKey) return scrubSecrets;
	const pattern = new RegExp([...apiKey].map(characterPattern).join(''), 'g');
	return (text) => scrubSecrets(text.replace(pattern, SECRET_REDACTED));
}
