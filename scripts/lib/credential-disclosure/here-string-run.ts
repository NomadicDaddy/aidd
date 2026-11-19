/**
 * Whether a PowerShell here-string written to a file is code the same script then runs.
 *
 * A here-string that is only written stays data when the writer names one literal path and that
 * path is not run later. An expression, a subexpression, a splat, or a comma-separated path array
 * names no single file, so it counts as run and the body stays judged (Roger 5Q-1).
 */

/** Writer parameters whose value is not the file written. */
const WRITER_VALUE_OPTIONS = new Set(['-encoding', '-stream', '-width']);
/** Writer parameters whose value is the file written. */
const WRITER_PATH_OPTIONS = new Set(['-filepath', '-literalpath', '-path']);
/** Commands that run a file they are given as a script. `bun test x.ts` is not one of these. */
const SCRIPT_RUNNERS = new Set([
	'.',
	'&',
	'bash',
	'cmd',
	'iex',
	'invoke-expression',
	'powershell',
	'pwsh',
	'sh',
	'start-process',
]);

function bareWord(word: string): string {
	return word.replace(/^[("'`]+|[)"'`;]+$/g, '').toLowerCase();
}

/** A runner's name, without a trailing `.exe`. */
function runnerName(word: string): string {
	return bareWord(word).replace(/\.exe$/, '');
}

/**
 * A path word as written, or '' when it is not one literal path.
 * @param raw The writer argument, as bash left it.
 * @returns The comparable path, or '' when the target must be treated as run.
 */
function literalPath(raw: string): string {
	const unquoted = raw.replace(/^["']+|["';]+$/g, '');
	// A comma is a path array (`-LiteralPath` is `string[]`): `x.ps1,y.ps1` is not one file.
	// A plain variable (`$p`) can be matched against a later run; any other of these characters
	// is an expression, a subexpression or a splat.
	if (
		unquoted === '' ||
		unquoted.includes(',') ||
		/[()${}@`]/.test(unquoted.replace(/^\$[A-Za-z_][\w:]*$/, ''))
	)
		return '';
	return bareWord(raw);
}

/**
 * The file a writer statement writes, or '' when it is not one literal path.
 * @param after The text after the here-string terminator, starting at the writer.
 * @returns The comparable path, or '' when the body must be judged.
 */
function writtenFile(after: string): string {
	const statement = (after.split(/[;\n]/)[0] ?? '').trim();
	const words = statement
		.replace(/^\|?\s*(?:Add-Content|Out-File|Set-Content|>{1,2})/i, '')
		.trim()
		.split(/\s+/)
		.filter(Boolean);
	for (let index = 0; index < words.length; index++) {
		const word = bareWord(words[index] ?? '');
		if (WRITER_PATH_OPTIONS.has(word)) return literalPath(words[index + 1] ?? '');
		if (WRITER_VALUE_OPTIONS.has(word)) index++;
		else if (word !== '' && !word.startsWith('-')) return literalPath(words[index] ?? '');
	}
	return '';
}

/**
 * True when the here-string's body is code: the written path is not one literal, or the same
 * script later runs that file.
 * @param after The writer statement, including a run on the same line.
 * @param rest Everything after the terminator, which is where a later run is read.
 * @returns Whether the body must stay judged.
 */
export function hereStringWrittenFileRuns(after: string, rest: string): boolean {
	const file = writtenFile(after);
	if (file === '') return true;
	const name = file.split(/[/\\]/).at(-1) ?? file;
	const names = (word: string): boolean => {
		const bare = bareWord(word);
		return bare === file || (bare.split(/[/\\]/).at(-1) ?? bare) === name;
	};
	for (const segment of rest.split(/[;\n|&]{1,2}(?=\s|$)|\n/)) {
		const words = segment.trim().split(/\s+/).filter(Boolean);
		if (words.length === 0) continue;
		if (names(words[0]!)) return true;
		if (SCRIPT_RUNNERS.has(runnerName(words[0]!)) && words.slice(1).some(names)) return true;
	}
	// `& x.ps1` can split on the `&`, leaving the name as its own command. The runner form is
	// covered above; this catches a call or dot-source whose operator was the separator.
	return new RegExp(
		`(?:^|[\\s;])[&.]\\s+["']?[^\\s;]*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
		'i',
	).test(rest);
}
