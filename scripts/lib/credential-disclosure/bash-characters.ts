/**
 * bash's own reading of a command's characters: which quote, if any, each one was read inside.
 * Split out of inert-text.ts, which finds PowerShell here-strings in that reading.
 */

export interface BashCharacter {
	readonly char: string;
	readonly offset: number;
	/** How bash read it: `escaped` follows a backslash, `none` is outside every quote. */
	readonly state: 'double' | 'escaped' | 'none' | 'single';
}

/** What an escape in bash's `$'...'` quotes stands for; any other escape is kept as written. */
const ANSI_C: Record<string, string> = {
	"'": "'",
	'"': '"',
	'\\': '\\',
	n: '\n',
	r: '\r',
	t: '\t',
};

/**
 * The characters bash passes on from `text`, each with its offset and how it was quoted. `$'...'`
 * expands nothing, so it reads as single-quoted with its common escapes decoded, and `$"..."` reads
 * as double-quoted; otherwise a `$'@"` opener reads as `$@"` (Morticia L-1 on d89e402d).
 */
export function bashCharacters(text: string): BashCharacter[] {
	const characters: BashCharacter[] = [];
	let quote: '"' | '$' | "'" | undefined;
	for (let offset = 0; offset < text.length; offset++) {
		const char = text[offset]!;
		const next = text[offset + 1];
		if (quote === '$') {
			if (char === "'") quote = undefined;
			else if (char === '\\' && next !== undefined && ANSI_C[next] !== undefined) {
				// One entry per character read, so the script stays indexable by entry.
				characters.push({ char: ANSI_C[next], offset, state: 'single' });
				offset++;
			} else characters.push({ char, offset, state: 'single' });
		} else if (quote === "'") {
			if (char === quote) quote = undefined;
			else characters.push({ char, offset, state: 'single' });
		} else if (quote === undefined && char === '$' && (next === "'" || next === '"')) {
			quote = next === "'" ? '$' : '"';
			offset++;
		} else if (char === '\\' && next === '\n') offset++;
		else if (char === '\\' && (quote === undefined || '"$\\`'.includes(next ?? '-'))) {
			if (next !== undefined)
				characters.push({ char: next, offset: ++offset, state: 'escaped' });
		} else if (quote === '"') {
			if (char === quote) quote = undefined;
			else characters.push({ char, offset, state: 'double' });
		} else if (char === '"' || char === "'") quote = char;
		else characters.push({ char, offset, state: 'none' });
	}
	return characters;
}
