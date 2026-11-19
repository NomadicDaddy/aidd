/**
 * Whether a PowerShell here-string written to a file can be proved to be data, never run.
 *
 * Only the narrow harmless case is proved (Roger and Morticia on 095c48fb, #59378-#59384). A
 * here-string is data only when its writer names one literal path, nothing follows the writer
 * statement in the script, and nothing earlier in the script could run that file later. Any
 * other shape keeps the body judged. There is deliberately no list of commands that run a file:
 * an interpreter, a wildcard, a pipeline into a loop, or a command nobody listed could run it,
 * and a missing name proves nothing. Widening this needs a real inert shape and its own review.
 */

/** Writer parameters whose value is not the file written. */
const WRITER_VALUE_OPTIONS = new Set(['-encoding', '-stream', '-width']);
/** Writer parameters whose value is the file written. */
const WRITER_PATH_OPTIONS = new Set(['-filepath', '-literalpath', '-path']);
/**
 * Set up before the here-string, each of these can run the file after it is written although
 * nothing follows the writer: a background job, an event subscription, a file watcher, or a
 * command started as a job with a trailing `&`.
 */
const DEFERRED_RUNNERS =
	/\bStart-(?:Thread)?Job\b|\bRegister-\w*Event\b|FileSystemWatcher|&\s*(?:\r?\n|$)/i;

function bareWord(word: string): string {
	return word.replace(/^[("'`]+|[)"'`;]+$/g, '').toLowerCase();
}

/**
 * A path word as written, or '' when it is not one literal path.
 * @param raw The writer argument, as bash left it.
 * @returns The comparable path, or '' when the body must be judged.
 */
function literalPath(raw: string): string {
	const unquoted = raw.replace(/^["']+|["';]+$/g, '');
	// A comma is a path array (`-LiteralPath` is `string[]`): `x.ps1,y.ps1` is not one file.
	// A plain variable (`$p`) is one path; any other of these characters is an expression, a
	// subexpression, a splat or a wildcard.
	if (
		unquoted === '' ||
		unquoted.includes(',') ||
		/[()${}@`*?[\]]/.test(unquoted.replace(/^\$[A-Za-z_][\w:]*$/, ''))
	)
		return '';
	return bareWord(raw);
}

/**
 * The file a writer statement writes, or '' when it is not one literal path.
 * @param statement The writer statement after the here-string terminator.
 * @returns The comparable path, or '' when the body must be judged.
 */
function writtenFile(statement: string): string {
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
 * True unless the here-string is proved to be data that nothing runs.
 * @param before The script before the here-string opens.
 * @param rest Everything after the terminator: the writer statement, then whatever follows it.
 * @returns Whether the body must stay judged.
 */
export function hereStringMayRun(before: string, rest: string): boolean {
	const end = rest.search(/[;\n]/);
	const statement = (end === -1 ? rest : rest.slice(0, end)).trim();
	const file = writtenFile(statement);
	if (file === '') return true;
	// Only the closing quote of the -Command argument may follow, and whitespace around it.
	const tail = end === -1 ? '' : rest.slice(end + 1);
	if (tail.replace(/["'\s;]/g, '') !== '') return true;
	if (DEFERRED_RUNNERS.test(before)) return true;
	// The file named earlier, as its own path word: `x` must not match inside `pwsh.exe`.
	const name = (file.split(/[/\\]/).at(-1) ?? file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`(?:^|[\\s"'\`=(,;/\\\\])${name}(?=$|[\\s"'\`;),])`, 'i').test(before);
}
