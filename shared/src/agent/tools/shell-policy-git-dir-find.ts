/**
 * The targets a `find` writes or removes, for the .git-directory check (shell-policy-git-dir.ts).
 *
 * A `find` is read by its parts: the start paths after any leading options, then its expression.
 * The start paths are targets only when the expression deletes what it finds (`-delete`) or hands
 * it to a command that writes or removes it (`-exec rm {} +`). The file a `-fprint`-style action
 * writes is always a target. A predicate consumes its value, so `-name -delete` names a file and
 * deletes nothing, and predicate values are never targets. The command an `-exec` runs is judged on
 * its own by the caller, because commandPositions reads the word after `-exec` as a command.
 */

/** What `find -exec` can run that this check judges. */
const FIND_RUNS = new Set(['cp', 'dd', 'install', 'ln', 'mv', 'rm', 'rmdir', 'tee', 'unlink']);
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);
const FIND_WRITES_FILE = new Set(['-fls', '-fprint', '-fprint0', '-fprintf']);
/** Predicates that take one value, which is never an action (`-newerXY` too). */
const FIND_TAKES_VALUE = new Set([
	'-amin',
	'-anewer',
	'-atime',
	'-cmin',
	'-cnewer',
	'-context',
	'-ctime',
	'-fstype',
	'-gid',
	'-group',
	'-ilname',
	'-iname',
	'-inum',
	'-ipath',
	'-iregex',
	'-iwholename',
	'-links',
	'-lname',
	'-maxdepth',
	'-mindepth',
	'-mmin',
	'-mtime',
	'-name',
	'-path',
	'-perm',
	'-printf',
	'-regex',
	'-regextype',
	'-samefile',
	'-size',
	'-type',
	'-uid',
	'-used',
	'-user',
	'-wholename',
	'-xtype',
]);
/** Options `find` takes before its start paths; `-D` takes a value. */
const FIND_LEADING = /^-(?:[HLP]|O\d*)$/;

interface FindActions {
	changes: boolean;
	written: string[];
}

/**
 * What the `find` writes or removes: its start paths when it changes what it finds, and the file
 * of any `-fprint`-style action.
 * @param args The words after `find`.
 * @returns The targets, for the caller to judge.
 */
export function findWriteTargets(args: readonly string[]): string[] {
	const { expression, starts } = findParts(args);
	const found: FindActions = { changes: false, written: [] };
	let at = 0;
	while (at < expression.length) at = readFindWord(expression, at, found);
	return found.changes ? [...starts, ...found.written] : found.written;
}

/**
 * Reads one word of a `find` expression and returns where the next starts. A predicate consumes
 * its value, so `-name -delete` names a file and deletes nothing; an `-exec` consumes its command
 * through `;` or `+`.
 */
function readFindWord(expression: readonly string[], at: number, found: FindActions): number {
	const word = expression[at] ?? '';
	if (word === '-delete') found.changes = true;
	if (FIND_EXEC.has(word)) return afterExec(expression, at, found);
	if (FIND_WRITES_FILE.has(word)) return afterWriteAction(expression, at, found);
	return at + (FIND_TAKES_VALUE.has(word) || word.startsWith('-newer') ? 2 : 1);
}

/** Notes whether an `-exec` runs a judged command, and skips its words through `;` or `+`. */
function afterExec(expression: readonly string[], at: number, found: FindActions): number {
	if (FIND_RUNS.has(baseName(expression[at + 1] ?? ''))) found.changes = true;
	const end = expression.findIndex((next, index) => index > at && (next === ';' || next === '+'));
	return end === -1 ? expression.length : end + 1;
}

/** Records the file a `-fprint`-style action writes, and skips its arguments. */
function afterWriteAction(expression: readonly string[], at: number, found: FindActions): number {
	found.written.push(expression[at + 1] ?? '');
	return at + (expression[at] === '-fprintf' ? 3 : 2);
}

/** Where the start paths begin: after `-H`/`-L`/`-P`, `-O`, `-D` and its value, and a `--`. */
function startOfPaths(args: readonly string[]): number {
	let at = 0;
	while (FIND_LEADING.test(args[at] ?? '') || args[at] === '-D') at += args[at] === '-D' ? 2 : 1;
	return args[at] === '--' ? at + 1 : at;
}

/** The start paths (after any leading options and `--`, or `.` when none) and the expression after them. */
function findParts(args: readonly string[]): { expression: string[]; starts: string[] } {
	const rest = args.slice(startOfPaths(args));
	const end = rest.findIndex((arg) => arg.startsWith('-') || arg === '(' || arg === '!');
	const split = end === -1 ? rest.length : end;
	// With no start path, find starts in the folder it runs in.
	const starts = split === 0 ? ['.'] : rest.slice(0, split);
	return { expression: rest.slice(split), starts };
}

/** A command word's program name: no folder, lower case, no `.exe`. */
export function baseName(word: string): string {
	return (word.split(/[\\/]/).pop() ?? word).toLowerCase().replace(/\.exe$/, '');
}
