/**
 * Writes into, and deletions of, a repository's `.git` directory.
 *
 * `rm -rf .git` takes every local commit, unpushed branch and stash with it, and the write-allowlist
 * guard can't report it afterwards because the repository it diffs against is gone. A write such as
 * `printf '[clean]\n\trequireForce = false\n' >> .git/config` changes what later git commands do
 * without spelling any setting the destructive-git check reads. So a command is refused when one of
 * its write or delete targets has `.git` as a whole path segment, in any letter case or through a
 * glob that matches it (Bun.Glob's matcher; a POSIX bracket class it can't read is refused). Names
 * that only start with `.git` (`.gitignore`, `.github`) and reads (`cat .git/config`,
 * `cp .git/config backup`) stay allowed.
 *
 * The supported command classes are the whole scope (Roger #101478):
 * - output redirections, read from the shell scanner's operators and complete words;
 * - every operand of `rm`, `rmdir`, `unlink`, `mv` and `tee`, honouring `--`;
 * - the destination of `cp`, `install` and `ln`: the `-t` folder (grouped, attached, or as a
 *   `--target-directory` prefix GNU accepts), or else the last operand, and for a lone
 *   `ln TARGET` the link it makes in the folder it runs in; every operand of `install -d`
 *   (grouped, or `--directory` and its prefixes). Options are read only before `--`, and each
 *   word takes one role (shell-policy-git-dir-args.ts);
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
import { parseArgs, type ParsedArgs } from './shell-policy-git-dir-args.ts';
import { baseName, findWriteTargets } from './shell-policy-git-dir-find.ts';
import { gitReadings, liftRedirections } from './shell-policy-git-input.ts';
import { simpleCommands } from './shell-policy-git.ts';
import { normalizePosixDrivePath } from './shell-policy-paths.ts';
import { commandPositions } from './shell-policy-shells.ts';
import { QUOTED_SPAN, type ShellToken, tokenizeShell } from './shell-policy-tokens.ts';

const GIT_DIRECTORY_ERROR =
	"ERROR: bash command writes to or deletes a repository's .git directory, which holds all local history and configuration; change repository state with git commands instead";

/** Every operand is removed or written. */
const ALL_OPERANDS = new Set(['mv', 'rm', 'rmdir', 'tee', 'unlink']);
/** The `-t` folder, or else the last operand, is written; the other operands are only read. */
const TARGET_WRITERS = new Set(['cp', 'install', 'ln']);

/** An output redirection and its target word; `>&` duplicates a descriptor and is not a file. */
/**
 * The operator that opens the next word for writing, at the end of the gap before it. A trailing
 * `>` covers `>`, `>>`, `&>`, `&>>` and `<>`; `>|` and `>&` end in their own character. After
 * `>&` the word may be a descriptor (`>&2`), which never names a `.git` folder.
 */
const OUTPUT_OPERATOR = />[|&]?[ \t]*$/;
/** Every letter-case spelling of `.git`, which a glob segment is matched against. */
const GIT_SPELLINGS = ['.git', '.giT', '.gIt', '.gIT', '.Git', '.GiT', '.GIt', '.GIT'];
/**
 * A bracket expression holding a POSIX class (`[[:alpha:]]`, `[[=a=]]`, `[[.a.]]`), which bash
 * matches and Bun.Glob does not, so it can't be judged here.
 */
const POSIX_CLASS = /\[[^\]]*\[[:=.]/;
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
	if (names(redirectTargets(reading))) return true;
	return [true, false].some((honourQuotes) =>
		simpleCommands(liftRedirections(reading), honourQuotes).some((segment) =>
			segmentWritesGitDirectory(segment, names),
		),
	);
}

/**
 * The files the command's redirections write, read from the shell scanner's own operators and
 * words: split quoting is one word (`>.g"it"/config`), and an escaped or quoted `>` is a word, not
 * an operator. Comment and heredoc words come with no operator before them, so they redirect
 * nothing.
 */
function redirectTargets(reading: string): string[] {
	return tokenizeShell(reading)
		.filter((token) => OUTPUT_OPERATOR.test(token.gap))
		.flatMap(targetSpellings);
}

/**
 * The path bash opens for a target word. A word with no quoted part is exact: each backslash escape
 * becomes the character it escapes (`a\>b` is `a>b`, `.git\ ` is `.git `). A word with a quoted
 * part, where a kept backslash may be a Windows separator, is judged both ways.
 */
function targetSpellings(token: ShellToken): string[] {
	if (!token.unquoted.includes(QUOTED_SPAN)) return [token.unquoted.replace(/\\([\s\S])/g, '$1')];
	return [token.text, token.text.split('\\').join('')];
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
	if (tool === 'dd')
		return args.filter((arg) => arg.startsWith('of=')).map((arg) => arg.slice(3));
	if (!ALL_OPERANDS.has(tool) && !TARGET_WRITERS.has(tool)) return [];
	const parsed = parseArgs(tool, args);
	const everything = [...parsed.operands, ...parsed.targets];
	if (ALL_OPERANDS.has(tool)) return everything;
	if (tool === 'install' && parsed.flags.has('d')) return everything;
	return destinations(parsed, tool === 'ln');
}

/**
 * The folders `-t` names, when it names one; else, for a lone `ln TARGET`, the link it makes in the
 * folder it runs in; otherwise the last operand.
 */
function destinations({ operands, targets }: ParsedArgs, linkInPlace: boolean): string[] {
	if (targets.length > 0) return targets;
	// `ln TARGET` alone makes its link, named after the target, in the folder it runs in.
	if (linkInPlace && operands.length === 1)
		return [operands[0]?.split(/[\\/]/).filter(Boolean).at(-1) ?? ''];
	const last = operands.at(-1);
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
	// A class this can't match is read as possibly naming .git, so the command is refused.
	if (POSIX_CLASS.test(segment)) return true;
	const glob = new Bun.Glob(segment);
	return GIT_SPELLINGS.some((spelling) => glob.match(spelling));
}
