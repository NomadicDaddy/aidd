import { tokenizeShell } from '../../../shared/src/agent/tools/shell-policy-tokens.ts';
import { type BashCharacter, bashCharacters } from './bash-characters.ts';
import { hereStringMayRun } from './here-string-run.ts';

/**
 * Credential paths that a command only writes or sends as text, never opens.
 *
 * The gate matched a credential path anywhere in a command, so an audit that wrote a list of probe
 * commands into a fixture file, or requested `/.env` from a local server to prove it is not served,
 * was reported as a disclosure of the file it named. Both helpers here are narrow on purpose: each
 * recognises one shape whose text cannot be a read, and anything else stays judged.
 */

/** Programs that open the files they are given. */
const FILE_READERS = new Set([
	'.',
	'awk',
	'base64',
	'bat',
	'cat',
	'cp',
	'gc',
	'get-content',
	'grep',
	'head',
	'less',
	'more',
	'mv',
	'od',
	'rg',
	'scp',
	'sed',
	'source',
	'strings',
	'tail',
	'tar',
	'type',
	'xxd',
	'zip',
]);

/** Programs that write their standard input to a file without interpreting it. */
const STDIN_WRITERS = new Set(['cat', 'tee']);

function programName(word: string): string {
	return (word.split(/[/\\]/).at(-1) ?? word).toLowerCase();
}

/** The simple command a heredoc operator belongs to: the text after the last separator. */
function heredocOwner(lineBeforeOperator: string): string {
	return lineBeforeOperator.split(/&&|\|\||[;|&]/).at(-1) ?? lineBeforeOperator;
}

/**
 * Removes the body of a heredoc that is plain data: its delimiter is quoted, so the shell expands
 * nothing in it, and it is fed to `cat` or `tee` writing a file. A body with an unquoted delimiter
 * can run a command substitution, and a body fed to a shell or an interpreter is executed, so both
 * are left in place.
 */
export function stripInertHeredocs(command: string): string {
	const lines = command.split('\n');
	const kept: string[] = [];
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index] ?? '';
		kept.push(line);
		const operator = /<<(-?)\s*(['"])([A-Za-z_]\w*)\2/.exec(line);
		if (operator === null) continue;
		const owner = heredocOwner(line.slice(0, operator.index));
		const words = tokenizeShell(owner).map((token) => token.text);
		const program = programName(words[0] ?? '');
		const redirectsToFile = /(?:^|[^<>&\d])>{1,2}(?!&)/.test(line.replace(operator[0], ''));
		const writesFile =
			STDIN_WRITERS.has(program) && (program === 'tee' ? words.length > 1 : redirectsToFile);
		if (!writesFile) continue;
		const delimiter = operator[3] ?? '';
		const stripTabs = operator[1] === '-';
		let end = index + 1;
		while (end < lines.length) {
			// A CRLF log leaves the carriage return on every line; the shell would see the
			// terminator, so the comparison must too, or the rest of the command reads as body.
			const candidate = (lines[end] ?? '').replace(/\r$/, '');
			if ((stripTabs ? candidate.replace(/^\t+/, '') : candidate) === delimiter) break;
			end += 1;
		}
		// With no terminator, the shell reads every remaining line as the body, so nothing after
		// the operator is a command. A run log that truncates a long command produces this shape.
		index = end;
	}
	return kept.join('\n');
}

/**
 * Cmdlets that write their pipeline input to a file without interpreting it.
 * Tee-Object is not one of them: a pipe to it, or to any other command, is judged.
 */
const HERE_STRING_WRITER = /^\s*(?:\|\s*(?:Add-Content|Out-File|Set-Content)\b|>{1,2})/i;

/** A terminator that sends the here-string down the pipeline instead of proving a writer. */
const PIPED_ONWARD = /^\s*\|/;

/** What precedes a PowerShell script argument in its simple command, as bash reads it. */
const POWERSHELL_SCRIPT_OWNER =
	/(?:^|[\s/\\])(?:powershell|pwsh)(?:\.exe)?\s(?:.*\s)?-(?:c|command)\s+$/is;

/** True when the bash word holding `start` is the script argument of `pwsh -Command`. */
function inPowerShellScript(characters: BashCharacter[], start: number): boolean {
	const unquoted = (index: number, pattern: RegExp): boolean =>
		characters[index]?.state === 'none' && pattern.test(characters[index]!.char);
	let word = start;
	while (word > 0 && !unquoted(word - 1, /[\s;|&]/)) word--;
	let statement = word;
	while (statement > 0 && !unquoted(statement - 1, /[\n;|&]/)) statement--;
	const owner = characters
		.slice(statement, word)
		.map(({ char }) => char)
		.join('');
	return POWERSHELL_SCRIPT_OWNER.test(owner);
}

/**
 * Masks the body of a PowerShell here-string that a `pwsh -Command` script only writes to a file,
 * as {@link stripInertHeredocs} drops a bash heredoc's. Codex wraps each PowerShell script in bash
 * quotes, and the quote readers here, which do not read backslashes as bash does, misread them
 * around a `\"` in the body; so the here-string is found in bash's own reading of the command and
 * only then masked in the raw text.
 *
 * A here-string is data only when {@link hereStringMayRun} proves nothing runs it: only the launcher
 * comes before it, its writer writes one bare data file, and nothing follows the writer in the
 * script. The opener may stand alone on its line or open the `-Command` argument (`-Command
 * "@'`, as codex on Windows writes it). A writer that is not proved, and a terminator that pipes
 * into any other command (Tee-Object, ForEach-Object, Invoke-Expression, anything else), is judged
 * line by line: only the `@'` and `'@` quotes are blanked. Left in place, that quote swallows the
 * body, so the splitter never sees the read. A body that is only written, or not used at all, still
 * runs whatever is evaluated while the string is built ({@link runningSpans}: bash's own
 * substitutions, and a `@"` body's `$(...)` subexpressions). Those spans are kept and judged, and the
 * rest of the body is masked as data, so literal text beside a `$(Get-Date)` is not taken for a
 * command. Any other here-string with no pipe and no writer stays text. The mask keeps every quote
 * and backslash, so the text around it reads as it did.
 */
export function maskInertHereStrings(command: string): string {
	const characters = bashCharacters(command);
	const script = characters.map(({ char }) => char).join('');
	// By UTF-16 unit, as the offsets are; a spread would split by code point.
	const masked = command.split('');
	for (const opener of script.matchAll(
		/(?<=^|\n|[ \t]-(?:[Cc]ommand|c)[ \t]+)[ \t]*@(['"])\r?\n/g,
	)) {
		const quote = opener[1]!;
		const start = opener.index + opener[0].indexOf('@');
		const terminator = new RegExp(`\\n${quote}@`).exec(script.slice(start));
		if (terminator === null) continue;
		const end = start + terminator.index + terminator[0].length;
		const after = script.slice(end).split('\n')[0] ?? '';
		if (!inPowerShellScript(characters, start)) continue;
		const region = characters.slice(start, end);
		const writerShaped = HERE_STRING_WRITER.test(after);
		// The here-string's own quote is what hid the body. Blanking it makes each line a command.
		const blankQuotes = (): void => {
			for (const at of [0, 1, region.length - 2, region.length - 1])
				if (region[at] !== undefined) masked[region[at]!.offset] = ' ';
		};
		// Piped on to anything but a proved writer, or written where the script may run it, the
		// whole body may run, so every line of it is judged.
		if (
			(PIPED_ONWARD.test(after) && !writerShaped) ||
			(writerShaped && hereStringMayRun(script.slice(0, start), script.slice(end)))
		) {
			writeDecoded(masked, region);
			blankQuotes();
			continue;
		}
		// Otherwise only what runs while the string is built is a command: the rest is data.
		const running = runningSpans(region, quote);
		if (running.size > 0) {
			maskExcept(masked, region, running);
			writeDecoded(
				masked,
				region.filter((_, index) => running.has(index)),
			);
			blankQuotes();
		} else if (writerShaped) maskExcept(masked, region, running);
	}
	return masked.join('');
}

/**
 * Writes what each decoded `$'...'` escape among `entries` stands for over its escape text, so the
 * classifier reads `$(Get-Content` where the command spelled `$(\x47et-Content` (Roger #61408).
 */
function writeDecoded(masked: string[], entries: BashCharacter[]): void {
	for (const [index, entry] of entries.entries()) {
		if (entry.width === undefined || entry.width === 0) continue;
		let value = entry.char;
		for (let next = index + 1; entries[next]?.width === 0; next++) value += entries[next]!.char;
		// A quote or backslash written raw would end or escape bash's own `$'...'` quote when the
		// command is parsed again, and swallow what follows it (Morticia M-2 on e30aeba7). Neither
		// spells a command or a path, so its escape text stays as written.
		if (/['"\\]/.test(value)) continue;
		masked[entry.offset] = value;
		for (let at = 1; at < entry.width; at++) masked[entry.offset + at] = '';
	}
}

/** Blanks every body character of `region` except quotes, backslashes, newlines and `keep`. */
function maskExcept(masked: string[], region: BashCharacter[], keep: Set<number>): void {
	const kept = new Set([...keep].map((index) => region[index]!.offset));
	for (let offset = region[0]!.offset; offset <= region.at(-1)!.offset; offset++)
		if (!kept.has(offset) && !'\'"\\\n'.includes(masked[offset]!)) masked[offset] = '_';
}

/**
 * The indexes of `region` that run while its here-string is built: text bash reads unquoted, a
 * `$(...)` or backtick substitution in bash's double quotes, and, in a PowerShell `@"` body, a
 * `$(...)` subexpression whatever bash quoting surrounds it. PowerShell's backtick is an escape, so
 * it runs nothing.
 */
function runningSpans(region: BashCharacter[], quote: string): Set<number> {
	const keep = new Set<number>();
	const span = (from: number, to: number): number => {
		const last = Math.min(to, region.length - 1);
		for (let index = from; index <= last; index++) keep.add(index);
		return last;
	};
	for (let index = 0; index < region.length; index++) {
		const { char, state } = region[index]!;
		const bashExpands = state === 'double';
		// PowerShell's backtick escapes the `$` after it, so `` `$( `` is literal text. Two backticks
		// are one literal backtick, so only an odd run escapes (Roger #61384, Morticia L-4).
		let backticks = 0;
		while (region[index - 1 - backticks]?.char === '`') backticks++;
		const escaped = !bashExpands && backticks % 2 === 1;
		if (state === 'none') keep.add(index);
		else if (
			char === '$' &&
			region[index + 1]?.char === '(' &&
			(bashExpands || (quote === '"' && !escaped))
		) {
			index = span(index, subexpressionClose(region, index + 1, bashExpands ? '\\' : '`'));
		} else if (char === '`' && bashExpands) {
			let close = index + 1;
			while (close < region.length && region[close]!.char !== '`') close++;
			index = span(index, close);
		}
	}
	return keep;
}

/**
 * The index of the `)` that closes the `(` at `open`, or the region's end when none does. A
 * parenthesis inside a quoted string is text, so `$(Write-Output ")"; ...)` runs past it (Morticia
 * M-1 on 6510e725). `escape` is the shell's escape character inside double quotes.
 */
function subexpressionClose(region: BashCharacter[], open: number, escape: string): number {
	let depth = 0;
	let inQuote: string | undefined;
	for (let at = open; at < region.length; at++) {
		const char = region[at]!.char;
		if (inQuote !== undefined) {
			if (char === escape && inQuote === '"') at++;
			else if (char === inQuote) inQuote = undefined;
		} else if (char === "'" || char === '"') inQuote = char;
		else if (char === '(') depth++;
		else if (char === ')' && --depth === 0) return at;
	}
	return region.length - 1;
}

/** True when some command opens a file named through the loop variable. */
export function loopVariableIsRead(name: string, segments: string[]): boolean {
	const references = [`$${name}`, `\${${name}`];
	for (const segment of segments) {
		const words = tokenizeShell(segment).map((token) => token.text);
		// A loop body's first command follows `do`, and a branch's follows `then` or `else`.
		while (['!', '{', 'do', 'else', 'then'].includes(words[0] ?? '')) words.shift();
		const program = programName(words[0] ?? '');
		const named = words.slice(1).filter((word) => references.some((ref) => word.includes(ref)));
		if (named.length === 0) continue;
		if (FILE_READERS.has(program)) return true;
		// An upload reads the file it names: `curl -T "$F"`, `curl -d @"$F"`.
		const uploads =
			named.some((word) => word.startsWith('@')) ||
			words.some((word) => ['--upload-file', '-T'].includes(word));
		if (uploads) return true;
		// A redirect from the variable opens it whatever the program is.
		if (
			references.some((ref) =>
				new RegExp(`<\\s*"?\\${ref.replace('{', '\\{')}`).test(segment),
			)
		)
			return true;
	}
	return false;
}
