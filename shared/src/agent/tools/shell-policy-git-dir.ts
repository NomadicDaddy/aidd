/**
 * Writes into, and deletions of, a repository's `.git` directory.
 *
 * `rm -rf .git` takes every local commit, unpushed branch and stash with it, and the write-allowlist
 * guard can't report it afterwards because the repository it diffs against is gone. A write such as
 * `printf '[clean]\n\trequireForce = false\n' >> .git/config` changes what later git commands do
 * without spelling any setting the destructive-git check reads. So a command is refused when one of
 * its write or delete targets has `.git` as a whole path segment, in any letter case or through a
 * glob that matches it. Names that only start with `.git` (`.gitignore`, `.github`) and reads
 * (`cat .git/config`, `cp .git/config backup`) stay allowed.
 *
 * The supported command classes are the whole scope (Roger #101478):
 * - output redirections;
 * - every operand of `rm`, `rmdir`, `unlink`, `mv` and `tee`, honouring `--`;
 * - the destination of `cp`, `install` and `ln` (the `-t` folder, or else the last operand), and
 *   every operand of `install -d`;
 * - `dd of=`;
 * - the start paths of a `find` that deletes or runs one of these commands, its `-exec` command's
 *   own operands, and the file of `-fprint`, `-fprint0`, `-fprintf` or `-fls`.
 *
 * A relative target is resolved from the command's directory and from every folder a `cd` or
 * `pushd` in it can reach, and judged relative to the workspace root, so another repository's
 * `.git` under a wider root is covered too. Each command is read the ways the destructive-git check
 * reads it (bound variables substituted, backslashes both kept and dropped).
 *
 * This is a preflight check on statically readable commands, not filesystem write isolation. Not
 * covered: in-place editors (`sed -i`, `perl -i`), `truncate`, `touch`, `mkdir`, `chmod` and
 * `chown` on `.git/`, any other program these lists don't name, and paths produced at runtime
 * (`ls -d .git | xargs rm -rf`).
 */

import { relative, resolve } from 'node:path';
import { relative as win32Relative, resolve as win32Resolve } from 'node:path/win32';

import { cdFolders } from './shell-policy-cd-folders.ts';
import { gitReadings, liftRedirections } from './shell-policy-git-input.ts';
import { simpleCommands } from './shell-policy-git.ts';
import { normalizePosixDrivePath } from './shell-policy-paths.ts';
import { commandPositions } from './shell-policy-shells.ts';
import { tokenizeShell } from './shell-policy-tokens.ts';

const GIT_DIRECTORY_ERROR =
	"ERROR: bash command writes to or deletes a repository's .git directory, which holds all local history and configuration; change repository state with git commands instead";

/** Every operand is removed or written. */
const ALL_OPERANDS = new Set(['mv', 'rm', 'rmdir', 'tee', 'unlink']);
/** The `-t` folder, or else the last operand, is written; the other operands are only read. */
const TARGET_WRITERS = new Set(['cp', 'install', 'ln']);
/** What `find -exec` can run that this check judges. */
const FIND_RUNS = new Set([...ALL_OPERANDS, ...TARGET_WRITERS, 'dd']);
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);
const FIND_WRITES_FILE = new Set(['-fls', '-fprint', '-fprint0', '-fprintf']);
/** Options `find` takes before its start paths; `-D` takes a value. */
const FIND_LEADING = /^-(?:[HLP]|O\d*)$/;

/** An output redirection and its target word; `>&` duplicates a descriptor and is not a file. */
const OUTPUT_REDIRECTION = /\d*(?:&>>?|>>|>\||>(?!&))[ \t]*("[^"]*"|'[^']*'|[^\s;|&()<>]+)/g;
const GLOB_CHARACTER = /[*?[]/;

type Names = (paths: readonly string[]) => boolean;

/**
 * The refusal for a command that writes to or deletes a `.git` directory, or null.
 * @param command The bash command.
 * @param bounds The command's directory and the workspace root.
 * @returns The refusal, or null when no supported write target is under `.git`.
 */
export function gitDirectoryWriteError(
	command: string,
	{ cwd, root }: { cwd: string; root: string },
): null | string {
	// Bound variables that can't all be resolved leave words this check can't read.
	const readings = gitReadings(command);
	if (readings === null) return GIT_DIRECTORY_ERROR;
	const writes = readings.some((reading) => readingWritesGitDirectory(reading, cwd, root));
	return writes ? GIT_DIRECTORY_ERROR : null;
}

function readingWritesGitDirectory(reading: string, cwd: string, root: string): boolean {
	const bases = baseFolders(reading, cwd);
	const names: Names = (paths) =>
		paths.some((path) => bases.some((base) => namesGitDirectory(path, base, root)));
	for (const match of reading.matchAll(OUTPUT_REDIRECTION)) {
		const target = match[1] ?? '';
		if (names([unquoted(target), target.split('\\').join('')])) return true;
	}
	return [true, false].some((honourQuotes) =>
		simpleCommands(liftRedirections(reading), honourQuotes).some((segment) =>
			segmentWritesGitDirectory(segment, names),
		),
	);
}

/**
 * The command's directory and every folder a `cd` or `pushd` in it can reach. Past cdFolders'
 * branch limit only the directory is used; the containment check refuses that command anyway.
 */
function baseFolders(reading: string, cwd: string): string[] {
	const words = tokenizeShell(reading).map((token) => token.text);
	return [cwd, ...(cdFolders(words, resolvePath(cwd, '.')) ?? [])];
}

/**
 * Bash drops an unquoted backslash and keeps a quoted one, which Git for Windows reads as a path
 * separator, so both spellings of the words are judged.
 */
function segmentWritesGitDirectory(segment: string, names: Names): boolean {
	const texts = tokenizeShell(segment).map((token) => token.text);
	const readings = [texts, texts.map((text) => text.split('\\').join(''))];
	return readings.some((words) => wordsWriteGitDirectory(words, names));
}

function wordsWriteGitDirectory(words: readonly string[], names: Names): boolean {
	return commandPositions([...words]).some((index) => {
		const args = words.slice(index + 1);
		const tool = baseName(words[index] ?? '');
		if (tool === 'find') return findWritesGitDirectory(args, names);
		return names(writeTargets(tool, args));
	});
}

/** What the tool writes or removes, from its arguments; empty for any tool this doesn't judge. */
function writeTargets(tool: string, args: readonly string[]): string[] {
	if (ALL_OPERANDS.has(tool)) return operands(args);
	if (tool === 'install' && args.includes('-d')) return operands(args);
	if (TARGET_WRITERS.has(tool)) return destinations(args);
	if (tool === 'dd')
		return args.filter((arg) => arg.startsWith('of=')).map((arg) => arg.slice(3));
	return [];
}

/**
 * A `find` is judged by its parts: its start paths when it deletes what it finds or hands it to a
 * judged command, and the file a `-fprint`-style action writes. Predicate values such as
 * `-name .git` are never targets. The command an `-exec` runs is judged on its own, with its own
 * operands, because commandPositions reads the word after `-exec` as a command.
 */
function findWritesGitDirectory(args: readonly string[], names: Names): boolean {
	const { actions, starts } = findParts(args);
	const changes =
		actions.includes('-delete') ||
		actions.some(
			(arg, at) => FIND_EXEC.has(arg) && FIND_RUNS.has(baseName(actions[at + 1] ?? '')),
		);
	if (changes && names(starts)) return true;
	const written = actions.flatMap((arg, at) =>
		FIND_WRITES_FILE.has(arg) ? [actions[at + 1] ?? ''] : [],
	);
	return names(written);
}

/** The start paths (after any leading options) and the expression that follows them. */
function findParts(args: readonly string[]): { actions: string[]; starts: string[] } {
	let at = 0;
	while (FIND_LEADING.test(args[at] ?? '') || args[at] === '-D') at += args[at] === '-D' ? 2 : 1;
	const rest = args.slice(at);
	const end = rest.findIndex((arg) => arg.startsWith('-') || arg === '(' || arg === '!');
	const split = end === -1 ? rest.length : end;
	return { actions: rest.slice(split), starts: rest.slice(0, split) };
}

/** The non-option arguments; after `--` every argument is one. */
function operands(args: readonly string[]): string[] {
	const end = args.indexOf('--');
	const before = (end === -1 ? args : args.slice(0, end)).filter((arg) => !arg.startsWith('-'));
	const after = end === -1 ? [] : args.slice(end + 1);
	return [...before, ...after].filter((arg) => arg !== '');
}

/** The `-t`/`--target-directory` folder when one is named, otherwise the last operand. */
function destinations(args: readonly string[]): string[] {
	const named = args.flatMap((arg, at) => {
		if (arg === '--target-directory' || /^-[A-Za-z]*t$/.test(arg)) return [args[at + 1] ?? ''];
		if (arg.startsWith('--target-directory=')) return [arg.slice('--target-directory='.length)];
		return /^-t./.test(arg) ? [arg.slice(2)] : [];
	});
	if (named.length > 0) return named;
	const last = operands(args).at(-1);
	return last === undefined ? [] : [last];
}

/** Whether the path, resolved from the base and taken relative to the root, has a `.git` segment. */
function namesGitDirectory(target: string, base: string, root: string): boolean {
	if (target === '') return false;
	const resolved = resolvePath(base, normalizePosixDrivePath(target, process.platform));
	const rel =
		process.platform === 'win32' ? win32Relative(root, resolved) : relative(root, resolved);
	return rel.split(/[\\/]/).some(segmentIsGit);
}

function resolvePath(base: string, target: string): string {
	return process.platform === 'win32' ? win32Resolve(base, target) : resolve(base, target);
}

/**
 * `.git` itself, in any case (NTFS and the macOS default ignore it), or a glob that matches it.
 * Bash only matches a leading dot with a literal one, so `*` never reaches `.git`.
 */
function segmentIsGit(segment: string): boolean {
	if (!segment.startsWith('.')) return false;
	if (!GLOB_CHARACTER.test(segment)) return segment.toLowerCase() === '.git';
	return globPattern(segment).test('.git');
}

function globPattern(segment: string): RegExp {
	let source = '';
	for (let index = 0; index < segment.length; index += 1) {
		const close = segment[index] === '[' ? segment.indexOf(']', index + 2) : -1;
		if (close === -1) {
			source += globCharacter(segment[index] ?? '');
		} else {
			const body = segment
				.slice(index + 1, close)
				.replace(/^!/, '^')
				.replace(/\\/g, '\\\\');
			source += `[${body}]`;
			index = close;
		}
	}
	return new RegExp(`^${source}$`, 'i');
}

function globCharacter(ch: string): string {
	if (ch === '*') return '.*';
	if (ch === '?') return '.';
	return ch.replace(/[.+^${}()|[\\\]]/g, '\\$&');
}

function baseName(word: string): string {
	return (word.split(/[\\/]/).pop() ?? word).toLowerCase().replace(/\.exe$/, '');
}

function unquoted(word: string): string {
	const quoted = /^(['"])([\s\S]*)\1$/.exec(word);
	return quoted === null ? word : (quoted[2] ?? '');
}
