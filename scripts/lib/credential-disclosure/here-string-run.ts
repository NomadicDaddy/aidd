/**
 * Whether a PowerShell here-string written to a file can be proved to be data, never run.
 *
 * Only the narrow harmless case is proved (Roger and Morticia on 095c48fb and 64bd714e, #59378 to
 * #59386 and #59411, #59413). A here-string is data only when all three hold:
 *   - nothing comes before it but the pwsh launcher itself, so no job, event, watcher, background
 *     command or earlier mention can run the file later;
 *   - its writer statement is one of the proven forms below, validated in full, writing a bare
 *     data file in the current directory, so nothing runs it on its own the way a profile, a git
 *     hook, an rc file, a package script or a startup item would be run;
 *   - nothing follows the writer statement in the script.
 * Any other shape keeps the body judged. There is deliberately no list of commands that run a
 * file, before or after: a shape nobody listed fails safe. Widening this needs a real inert shape
 * and its own review.
 */

/**
 * A bare data file name: no directory, no variable or expression, and a data extension only. A
 * script extension, an rc file, a profile, a hook or a package manifest is not one, since another
 * tool runs those without being told (Morticia on 64bd714e).
 */
const DATA_FILE = String.raw`(?!package\.json\b)[\w-][\w.-]*\.(?:txt|md|json|csv|log)`;
const LITERAL = String.raw`(?:'${DATA_FILE}'|"${DATA_FILE}"|${DATA_FILE})`;
/**
 * The writer statements this proves, each in full, and nothing else (Roger on 64bd714e): a pipe
 * into Out-File, Set-Content or Add-Content, with -LiteralPath, -Path or -FilePath or none, one
 * data file and at most an -Encoding word, or a `>`/`>>` redirect to one data file. The closing
 * quote of the -Command argument may follow the statement.
 */
const PROVEN_WRITER = new RegExp(
	String.raw`^(?:\|\s*(?:Out-File|Set-Content|Add-Content)(?:\s+-(?:LiteralPath|Path|FilePath))?\s+${LITERAL}(?:\s+-Encoding\s+[\w-]+)?|>{1,2}\s*${LITERAL})\s*["']?$`,
	'i',
);
/**
 * Everything before the here-string, as bash reads it (quotes removed), when it is only the
 * launcher: pwsh or powershell with optional .exe, after an optional path, then launch flags and
 * -Command or -c. A path may hold spaces only after a drive letter (`C:\Program Files\...`), and
 * never a `;`, `&` or `|`, so no other command can sit in front of it.
 */
const LAUNCHER_ONLY =
	/^\s*(?:[A-Za-z]:[\\/][^;&|\n]*?[\\/]|[\w.\\/-]*[\\/])?(?:pwsh|powershell)(?:\.exe)?(?:\s+-(?:NoProfile|NoLogo|NonInteractive))*\s+-(?:Command|c)\s*$/i;

/**
 * True unless the here-string is proved to be data that nothing runs.
 * @param before The script before the here-string opens.
 * @param rest Everything after the terminator: the writer statement, then whatever follows it.
 * @returns Whether the body must stay judged.
 */
export function hereStringMayRun(before: string, rest: string): boolean {
	if (!LAUNCHER_ONLY.test(before)) return true;
	const end = rest.search(/[;\n]/);
	const statement = (end === -1 ? rest : rest.slice(0, end)).trim();
	if (!PROVEN_WRITER.test(statement)) return true;
	// Only the closing quote of the -Command argument may follow, and whitespace around it.
	const tail = end === -1 ? '' : rest.slice(end + 1);
	return tail.replace(/["'\s;]/g, '') !== '';
}
