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
 * - output redirections outside quotes;
 * - every operand of `rm`, `rmdir`, `unlink`, `mv` and `tee`, honouring `--`;
 * - the destination of `cp`, `install` and `ln`: the `-t` folder (grouped, attached, or as a
 *   `--target-directory` prefix GNU accepts), or else the last operand, and for a lone
 *   `ln TARGET` the link it makes in the folder it runs in; every operand of `install -d`
 *   (grouped, or `--directory` and its prefixes). Options are read only before `--`;
 * - `dd of=`;
 * - the start paths of a `find` that deletes or runs one of these commands, its `-exec` command's
 *   own operands, and the file of `-fprint`, `-fprint0`, `-fprintf` or `-fls`
 *   (shell-policy-git-dir-find.ts).
 *
 * A relative target is resolved from the command's directory and from every folder a `cd` or
 * `pushd` in it can reach, and judged relative to the workspace root, so another repository's
 * `.git` under a wider root is covered too. Each command is read the ways the destructive-git check
 * reads it (bound variables substituted, backslashes both kept and dropped).
 *
 * This is a preflight check on statically readable commands, not filesystem write isolation. Not
 * covered: in-place editors (`sed -i`, `perl -i`), `truncate`, `touch`, `mkdir`, `chmod` and
 * `chown` on `.git/`; a `find` whose predicates, not its start paths, reach into `.git`
 * (`find . -name index.lock -delete`, and `find . -delete`, which descends into it); any other
 * program these lists don't name; and paths produced at runtime (`ls -d .git | xargs rm -rf`).
 */

import { relative, resolve } from 'node:path';
import { relative as win32Relative, resolve as win32Resolve } from 'node:path/win32';

import { cdFolders } from './shell-policy-cd-folders.ts';
import { baseName, findWriteTargets } from './shell-policy-git-dir-find.ts';
import { gitReadings, liftRedirections } from './shell-policy-git-input.ts';
import { simpleCommands } from './shell-policy-git.ts';
import { normalizePosixDrivePath } from './shell-policy-paths.ts';
import { commandPositions } from './shell-policy-shells.ts';
import { scanShell, tokenizeShell } from './shell-policy-tokens.ts';

const GIT_DIRECTORY_ERROR =
	"ERROR: bash command writes to or deletes a repository's .git directory, which holds all local history and configuration; change repository state with git commands instead";

/** Every operand is removed or written. */
const ALL_OPERANDS = new Set(['mv', 'rm', 'rmdir', 'tee', 'unlink']);
/** The `-t` folder, or else the last operand, is written; the other operands are only read. */
const TARGET_WRITERS = new Set(['cp', 'install', 'ln']);

/** An output redirection and its target word; `>&` duplicates a descriptor and is not a file. */
const OUTPUT_REDIRECTION = /\d*(?:&>>?|>>|>\||>(?!&))[ \t]*("[^"]*"|'[^']*'|[^\s;|&()<>]+)/g;
const GLOB_CHARACTER = /[*?[]/;
/** Short options of `cp`, `install` and `ln` that take a value (`-t` is read on its own). */
const SHORT_TAKES_VALUE = new Set(['g', 'm', 'o', 'S']);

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
	for (const match of unquotedOperators(reading).matchAll(OUTPUT_REDIRECTION)) {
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
 * The reading with each `>` inside quotes replaced, so only redirections bash would perform are
 * matched; a quoted target after a real one (`> ".git/config"`) is kept.
 */
function unquotedOperators(reading: string): string {
	const { chars, quoted } = scanShell(reading);
	for (const { end, start } of quoted) {
		for (let at = start; at < end; at += 1) if (chars[at] === '>') chars[at] = '_';
	}
	return chars.join('');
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
		return names(tool === 'find' ? findWriteTargets(args) : writeTargets(tool, args));
	});
}

/** What the tool writes or removes, from its arguments; empty for any tool this doesn't judge. */
function writeTargets(tool: string, args: readonly string[]): string[] {
	if (ALL_OPERANDS.has(tool)) return operands(args);
	if (tool === 'install' && options(args).some(makesDirectories)) return operands(args);
	if (TARGET_WRITERS.has(tool)) return destinations(args, tool === 'ln');
	if (tool === 'dd')
		return args.filter((arg) => arg.startsWith('of=')).map((arg) => arg.slice(3));
	return [];
}

/** The non-option arguments; after `--` every argument is one. */
function operands(args: readonly string[]): string[] {
	const end = args.indexOf('--');
	const before = options(args).filter((arg) => !arg.startsWith('-'));
	const after = end === -1 ? [] : args.slice(end + 1);
	return [...before, ...after].filter((arg) => arg !== '');
}

/** The arguments before `--`; after it, an option-shaped word is a literal operand. */
function options(args: readonly string[]): readonly string[] {
	const end = args.indexOf('--');
	return end === -1 ? args : args.slice(0, end);
}

/**
 * The `-t`/`--target-directory` folder when one is named, attached or not; else, for a lone
 * `ln TARGET`, the link it makes; otherwise the last operand.
 */
function destinations(args: readonly string[], linkInPlace: boolean): string[] {
	const named = options(args).flatMap((arg, at) => targetFolder(arg, args[at + 1] ?? ''));
	if (named.length > 0) return named;
	const found = operands(args);
	// `ln TARGET` alone makes its link, named after the target, in the folder it runs in.
	if (linkInPlace && found.length === 1)
		return [found[0]?.split(/[\\/]/).filter(Boolean).at(-1) ?? ''];
	const last = found.at(-1);
	return last === undefined ? [] : [last];
}

/** `install -d`, `-vd` or `--directory` (or a prefix GNU accepts, `--dir`) makes every operand a folder. */
function makesDirectories(arg: string): boolean {
	return clusterIndex(arg, 'd') !== -1 || longOption(arg, 'directory', 2) !== null;
}

/**
 * The folder a `-t` names: alone (`-t DIR`), at the end of a cluster (`-vt DIR`), with the folder
 * attached (`-t.git`, `-vt.git`), or as `--target-directory` or a prefix GNU accepts (`--target`).
 */
function targetFolder(arg: string, next: string): string[] {
	const long = longOption(arg, 'target-directory', 1);
	if (long !== null) return [long.value ?? next];
	const at = clusterIndex(arg, 't');
	if (at === -1) return [];
	return [arg.slice(at + 1) || next];
}

/**
 * Where `flag` sits in a short-option cluster such as `-vt`, or -1. A letter that takes a value ends
 * the cluster, because the rest of the word is that value (`-m755`, `-Sbak`).
 */
function clusterIndex(arg: string, flag: string): number {
	if (!/^-[^-]/.test(arg)) return -1;
	for (let at = 1; at < arg.length; at += 1) {
		if (arg[at] === flag) return at;
		if (SHORT_TAKES_VALUE.has(arg[at] ?? '')) return -1;
	}
	return -1;
}

/** A long option written as `full` or a prefix of it at least `shortest` letters long, and its `=` value. */
function longOption(arg: string, full: string, shortest: number): { value?: string } | null {
	if (!arg.startsWith('--')) return null;
	const equals = arg.indexOf('=');
	const name = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
	if (name.length < shortest || !full.startsWith(name)) return null;
	return equals === -1 ? {} : { value: arg.slice(equals + 1) };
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

function unquoted(word: string): string {
	const quoted = /^(['"])([\s\S]*)\1$/.exec(word);
	return quoted === null ? word : (quoted[2] ?? '');
}
