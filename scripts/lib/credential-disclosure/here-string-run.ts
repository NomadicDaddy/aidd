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

/**
 * The writer statements this proves, each in full, and nothing else (Roger on 64bd714e): a pipe
 * into Out-File, Set-Content or Add-Content, with -LiteralPath, -Path or -FilePath or none, one
 * literal path and at most an -Encoding word, or a `>`/`>>` redirect to one literal path. The path
 * is a plain file name or relative or absolute path, optionally quoted as one word. A variable,
 * an expression, a splat, an array, a wildcard or any other argument is not one of these, so the
 * body stays judged. The closing quote of the -Command argument may follow the statement.
 */
const LITERAL = String.raw`(?:'[\w.:\\/-]+'|"[\w.:\\/-]+"|[\w.:\\/-]+)`;
const PROVEN_WRITER = new RegExp(
	String.raw`^(?:\|\s*(?:Out-File|Set-Content|Add-Content)(?:\s+-(?:LiteralPath|Path|FilePath))?\s+(${LITERAL})(?:\s+-Encoding\s+[\w-]+)?|>{1,2}\s*(${LITERAL}))\s*["']?$`,
	'i',
);
/**
 * Set up before the here-string, each of these can run the file after it is written although
 * nothing follows the writer: a background job, an event subscription, a file watcher, or a
 * command started as a job with a trailing `&`.
 */
const DEFERRED_RUNNERS =
	/\bStart-(?:Thread)?Job\b|\bRegister-\w*Event\b|FileSystemWatcher|&\s*(?:\r?\n|$)/i;

/**
 * The file a writer statement writes, or '' when the whole statement is not a proven form.
 * @param statement The writer statement after the here-string terminator.
 * @returns The written path in lower case, or '' when the body must be judged.
 */
function writtenFile(statement: string): string {
	const match = PROVEN_WRITER.exec(statement);
	const path = match?.[1] ?? match?.[2];
	return path === undefined ? '' : path.replace(/^["']|["']$/g, '').toLowerCase();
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
