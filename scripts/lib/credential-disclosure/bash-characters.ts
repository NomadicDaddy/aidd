/**
 * bash's own reading of a command's characters: which quote, if any, each one was read inside.
 * Split out of inert-text.ts, which finds PowerShell here-strings in that reading.
 */

export interface BashCharacter {
	readonly char: string;
	readonly offset: number;
	/** How bash read it: `escaped` follows a backslash, `none` is outside every quote. */
	readonly state: 'double' | 'escaped' | 'none' | 'single';
	/**
	 * Set only on a decoded `$'...'` escape: how many characters of the text this entry stands for.
	 * The escape's first unit carries its length, and any further unit of the same escape carries 0.
	 */
	readonly width?: number;
}

/** The one-letter escapes bash decodes in `$'...'` quotes. */
const ANSI_C: Record<string, string> = {
	'?': '?',
	"'": "'",
	'"': '"',
	'\\': '\\',
	a: '\x07',
	b: '\b',
	e: '\x1b',
	E: '\x1b',
	f: '\f',
	n: '\n',
	r: '\r',
	t: '\t',
	v: '\v',
};

/** The digits bash reads after each numeric `$'...'` escape, with their radix. */
const ANSI_C_NUMERIC: Record<string, { digits: RegExp; radix: number; skip: number }> = {
	u: { digits: /^[\dA-Fa-f]{1,4}/, radix: 16, skip: 1 },
	U: { digits: /^[\dA-Fa-f]{1,8}/, radix: 16, skip: 1 },
	x: { digits: /^[\dA-Fa-f]{1,2}/, radix: 16, skip: 1 },
};

/**
 * The `$'...'` escape whose backslash is at `at`: what it decodes to and how many characters of
 * `text` it spans, or undefined when bash keeps it as written. Every form bash decodes is read,
 * octal `\nnn`, `\xHH`, `\uHHHH`, `\UHHHHHHHH` and `\cX` included, because each can spell a `$`
 * (Morticia L-3 on 7b14540c).
 */
function ansiCEscape(text: string, at: number): { length: number; value: string } | undefined {
	const next = text[at + 1];
	if (next === undefined) return undefined;
	const letter = ANSI_C[next];
	if (letter !== undefined) return { length: 2, value: letter };
	if (next === 'c' && text[at + 2] !== undefined)
		return { length: 3, value: String.fromCharCode(text.charCodeAt(at + 2) & 0x1f) };
	const numeric = /[0-7]/.test(next)
		? { digits: /^[0-7]{1,3}/, radix: 8, skip: 0 }
		: ANSI_C_NUMERIC[next];
	if (numeric === undefined) return undefined;
	const digits = numeric.digits.exec(text.slice(at + 1 + numeric.skip))?.[0];
	const parsed = digits === undefined ? NaN : Number.parseInt(digits, numeric.radix);
	if (!Number.isInteger(parsed) || parsed > 0x10ffff) return undefined;
	// An octal escape is one byte, so bash wraps a value above \377: \501 is `A`, and \400 is a NUL
	// that ends the string (Roger #61948).
	const code = numeric.radix === 8 ? parsed & 0xff : parsed;
	return { length: 1 + numeric.skip + digits!.length, value: String.fromCodePoint(code) };
}

/**
 * The characters bash passes on from `text`, each with its offset and how it was quoted. `$'...'`
 * expands nothing, so it reads as single-quoted with its escapes decoded, and `$"..."` reads as
 * double-quoted; otherwise a `$'@"` opener reads as `$@"` (Morticia L-1 on d89e402d).
 */
export function bashCharacters(text: string): BashCharacter[] {
	const characters: BashCharacter[] = [];
	let quote: '"' | '$' | "'" | undefined;
	for (let offset = 0; offset < text.length; offset++) {
		const char = text[offset]!;
		const next = text[offset + 1];
		if (quote === '$') {
			const decoded = char === '\\' ? ansiCEscape(text, offset) : undefined;
			if (char === "'") quote = undefined;
			else if (decoded !== undefined) {
				// One entry per UTF-16 unit read, so the script stays indexable by entry.
				decoded.value.split('').forEach((unit, index) => {
					const width = index === 0 ? decoded.length : 0;
					characters.push({ char: unit, offset, state: 'single', width });
				});
				offset += decoded.length - 1;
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

/**
 * `command` with every `$'...'` span bash reads outside other quotes rewritten as the single-quoted
 * text bash decodes it to, and every `$"..."` as plain double quotes, so the classifier sees the
 * path a command really names (`cat ~/$'.aidd/\143onfig.json'` reads `~/.aidd/config.json`). A
 * decoded quote is spliced in as `'"'"'`, never written raw, so it cannot end, open or escape a
 * quote: the command's boundaries stay bash's own. An escape bash keeps as written stays as written,
 * and a decoded NUL ends the string, as it does in bash.
 * @param command A command line, after inert heredocs and here-strings are masked.
 * @returns The same command with its ANSI-C and locale quotes read as bash reads them.
 */
export function decodeAnsiCQuotes(command: string): string {
	let out = '';
	let quote: '"' | "'" | undefined;
	for (let offset = 0; offset < command.length; offset++) {
		const char = command[offset]!;
		const next = command[offset + 1];
		if (quote === "'") {
			if (char === quote) quote = undefined;
			out += char;
		} else if (char === '\\' && next !== undefined && (!quote || '"$\\`\n'.includes(next))) {
			out += char + next;
			offset++;
		} else if (quote === '"') {
			if (char === quote) quote = undefined;
			out += char;
		} else if (char === '$' && next === "'") {
			const span = readAnsiC(command, offset + 2);
			out += `'${span.value.split("'").join(`'"'"'`)}'`;
			offset = span.end;
		} else if (char === '$' && next === '"') {
			quote = '"';
			out += '"';
			offset++;
		} else {
			if (char === '"' || char === "'") quote = char;
			out += char;
		}
	}
	return out;
}

/** The decoded body of the `$'...'` that starts at `start`, and the offset of its closing quote. */
function readAnsiC(command: string, start: number): { end: number; value: string } {
	let value = '';
	let at = start;
	for (; at < command.length && command[at] !== "'"; at++) {
		const decoded = command[at] === '\\' ? ansiCEscape(command, at) : undefined;
		if (decoded === undefined) value += command[at]!;
		else {
			value += decoded.value;
			at += decoded.length - 1;
		}
	}
	const nul = value.indexOf('\0');
	return { end: at, value: nul < 0 ? value : value.slice(0, nul) };
}
