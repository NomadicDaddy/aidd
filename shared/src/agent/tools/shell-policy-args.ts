import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolve as win32Resolve } from 'node:path/win32';

import { resolveRealRoot, verifyRealPathWithinRoot } from './constants.ts';
import { expandShellTokens } from './shell-policy-expansion.ts';
import { checkGlobMatches, hasGlobCharacters } from './shell-policy-glob.ts';
import { isPathWithinWorkspaceRoot, normalizePosixDrivePath } from './shell-policy-paths.ts';
import { shellStructure } from './shell-policy-structure.ts';
import { scanShell } from './shell-policy-tokens.ts';

/**
 * General argument containment for the bash workspace policy.
 *
 * The named checks in `shell-policy.ts` (absolute tokens, `cd`, redirects, `cp`/`mv`/`tee`
 * destinations) each bound one syntactic position. Everything else reached the shell unchecked:
 * `cat ../outside.txt`, `cp ../outside.txt inside.txt`, `rm ../outside.txt` and
 * `cat "/etc/passwd"` (quoted, so the absolute sweep — which blanks quoted spans — never saw it)
 * all passed policy. This module closes that by resolving *every* argument against the workspace
 * root, so containment is a property of the command rather than of the handful of positions
 * someone remembered to enumerate. The arguments it resolves are the statically expanded ones
 * (see `shell-policy-expansion.ts`), so a value bash assembles at runtime is judged as the path it
 * becomes rather than as the spelling that produced it.
 */

const ASSIGNMENT_NAME = /^([A-Za-z_][A-Za-z0-9_]*)=/;
const CDPATH_ASSIGNMENT = /^CDPATH\+?=/;

/**
 * True when the command contains command substitution — `$(...)`, backticks, or the process
 * substitutions `<(...)`/`>(...)` — whose value is produced by another command at runtime and
 * therefore cannot be bounded lexically. This is the generic form of the `cd "$(...)"` hole:
 * `cat $(printf '%s' /etc/passwd)` carries no path a static filter can see.
 *
 * Arithmetic expansion `$((...))` is exempt: it evaluates to a number, not a path. A nested
 * substitution inside one — `$(( $(id -u) + 1 ))` — still matches at the inner `$(`.
 */
export function usesCommandSubstitution(command: string): boolean {
	return /\$\((?!\()|`|[<>]\(/.test(command);
}

/**
 * Resolve every argument of the command against the workspace root and reject any that lands
 * outside it, lexically (`../`, absolute) or after realpath resolution (symlink escape).
 *
 * `root` is the lexical workspace root used by the sibling checks; the realpath pass compares
 * against the realpath of that root, because the root itself is frequently a symlink (temp dirs
 * on CI and macOS) and a realpath-vs-lexical comparison would then reject everything.
 */
export function checkArgumentContainment(command: string, root: string): null | string {
	const scan = scanShell(command);
	const words = scan.tokens;
	if (words.some(({ text }) => CDPATH_ASSIGNMENT.test(text.split('\\').join('')))) {
		return "ERROR: bash command assigns CDPATH, which changes where 'cd' resolves and cannot be bounded to the workspace";
	}
	const realRoot = resolveRealRoot(root);
	// The realpath walk climbs ancestors until it finds one that exists. If the root itself does
	// not exist on disk (unit tests use notional roots like `/projects/app`) the walk sails past
	// it and reports the root's own parent as an escape, failing every command. Symlink
	// resolution is meaningless without a real root, so skip that half of the check instead.
	const canResolveLinks = existsSync(realRoot);
	// Arguments are judged after static expansion (`shell-policy-expansion.ts`): a token spelled
	// `$a$a` or `$PWD/../x` is checked as the `..` that bash will actually hand to the program.
	const expansion = expandShellTokens(words, shellStructure(words, scan.gap));
	if ('error' in expansion) return expansion.error;
	const folders = canResolveLinks ? [realRoot, ...cdFolders(expansion.tokens, realRoot)] : [];
	for (const token of expansion.tokens) {
		for (const candidate of pathCandidates(token)) {
			const violation =
				checkCandidate(candidate, root, realRoot, canResolveLinks) ??
				checkFromFolders(candidate, folders, realRoot, true);
			if (violation !== null) return violation;
		}
		for (const candidate of attachedOptionValues(token)) {
			const violation =
				checkCandidate(candidate, root, realRoot, canResolveLinks) ??
				checkFromFolders(candidate, folders, realRoot, false);
			if (violation !== null) return `${violation} (in ${token}; ${ATTACHED_VALUE_HINT})`;
		}
	}
	return null;
}

/** A `cd`/`pushd` option word such as `-P`, `-L`, `-e`, `-@` or `-n`, never the folder itself. */
const CD_OPTION = /^-[A-Za-z@]+$/;

/**
 * Every folder a `cd` or `pushd` in the command can move into, each resolved from the one before,
 * so `cd a && cd b` gives `a` and `a/b`. A relative path after a `cd` is resolved there by bash,
 * not at the root, so a link inside that folder was never judged: `cd sub && cat link/x` read
 * through `sub/link` while `cat sub/link/x` was refused. This over-approximates (a subshell's
 * `cd`, a `popd`, a `cd` that fails), which only means a path is also judged from a folder it may
 * not run in; a target that cannot be read statically is already refused by the `cd` check.
 * The expanded words no longer say whether a backslash was quoted, so each is read every way bash
 * could have read it: `c\d s\ub` runs `cd sub`, while `cd 's\ub'` enters a folder named `s\ub`.
 * A target with more than one reading branches the folders that follow it.
 * @param words The command's statically expanded words.
 * @param realRoot The workspace root's real path.
 * @returns The folders, in command order.
 */
function cdFolders(words: readonly string[], realRoot: string): string[] {
	const readings = words.map(backslashReadings);
	const word = (at: number) => readings[at]?.at(-1) ?? '';
	const resolveFn = process.platform === 'win32' ? win32Resolve : resolve;
	const folders: string[] = [];
	let currents = [realRoot];
	for (let index = 0; index < words.length; index += 1) {
		const command = readings[index] ?? [];
		const isPushd = command.includes('pushd');
		if (!command.includes('cd') && !isPushd) continue;
		// Options come before the operand: `cd -P sub` and `pushd -n sub` still move into sub.
		let at = index + 1;
		while (CD_OPTION.test(word(at))) at += 1;
		const endOfOptions = word(at) === '--';
		if (endOfOptions) at += 1;
		const targets = (readings[at] ?? []).filter(
			// A lone `-` is the previous folder, already in the list. `+N`/`-N` rotate pushd's
			// stack; to `cd` they are ordinary names, so `cd +1` and `cd -- -P` enter those folders.
			(target) =>
				target !== '' &&
				target !== '-' &&
				!(isPushd && !endOfOptions && /^[-+]\d+$/.test(target)),
		);
		if (targets.length === 0) continue;
		const next = new Set<string>();
		for (const base of currents) {
			for (const target of targets) {
				next.add(resolveFn(base, normalizePosixDrivePath(target, process.platform)));
			}
		}
		currents = [...next].slice(0, MAX_CD_BRANCHES);
		folders.push(...currents);
	}
	return folders;
}

/** How many folder readings a command keeps; past it, later `cd`s extend only the first ones. */
const MAX_CD_BRANCHES = 16;

/**
 * Every way bash can read a word whose quoting static expansion has removed: as written (the
 * backslash was quoted), with each backslash escaping the next character, and with every
 * backslash gone. The last is the most common reading, and the one option words are matched on.
 * @param word One expanded word.
 * @returns The distinct readings, the fully unescaped one last.
 */
function backslashReadings(word: string): string[] {
	if (!word.includes('\\')) return [word];
	const escaped = word.replace(/\\(.)/gs, '$1');
	const removed = word.split('\\').join('');
	const readings = [word];
	for (const reading of [escaped, removed])
		if (!readings.includes(reading)) readings.push(reading);
	return readings;
}

/**
 * Judge a path from every folder the command can run it in: through the links there, and, for a
 * glob, against every match there. The root's own literal check has already been made.
 * @param candidate The path argument.
 * @param folders The root first, then each `cd` folder.
 * @param realRoot The workspace root's real path.
 * @param withGlobs Whether glob characters are expanded.
 * @returns The first violation, or null.
 */
function checkFromFolders(
	candidate: string,
	folders: readonly string[],
	realRoot: string,
	withGlobs: boolean,
): null | string {
	for (const [index, folder] of folders.entries()) {
		const literal = index === 0 ? null : checkSymlinkContainment(candidate, realRoot, folder);
		if (literal !== null) return literal;
		if (!withGlobs || !hasGlobCharacters(candidate)) continue;
		const glob = checkGlobMatches(candidate, folder, (match) =>
			checkSymlinkContainment(match, realRoot, folder),
		);
		if (glob !== null) return glob;
	}
	return null;
}

const ATTACHED_VALUE_HINT =
	'a value attached to a short option is judged at every split, so pass it as a separate argument';

/**
 * The path-bearing parts of one token.
 *
 * A bare flag (`-la`, `--oneline`, `-5`, `-`) is never a path, so it is dropped — that exemption
 * is what keeps `git log --oneline -5` and `ls -la` working. A token with an `=` contributes its
 * right-hand side as well as itself, so `dd of=../out`, `--output=../out` and `VAR=../out` are
 * all inspected; without it the `..` sits behind a prefix and resolves to a harmless literal
 * segment. A `NAME=value` right-hand side is a colon list to `PATH` and its kin, so each element
 * is its own candidate: `PATH=ab:../outside` runs a program from outside. A value attached to a
 * short option (`-C../outside`) is judged separately, by `attachedOptionValues`.
 */
function pathCandidates(token: string): string[] {
	if (token === '') return [];
	const equals = token.indexOf('=');
	if (token.startsWith('-')) return equals > 0 ? [token.slice(equals + 1)] : [];
	if (equals <= 0) return [token];
	const value = token.slice(equals + 1);
	const assignment = ASSIGNMENT_NAME.exec(token);
	if (assignment === null) return [token, value];
	return [token, value, ...colonElements(value, assignment[1] === 'PATH')];
}

/**
 * The values a short option may carry attached: getopt reads `tar -C../outside` as `-C ../outside`
 * and `sort -o/etc/x` as `-o /etc/x`.
 *
 * Which letter takes the value isn't known, and nothing in the token says: `-xC/etc` is tar's
 * `-x -C /etc`, while `-osrc/out.txt` is sort's `-o src/out.txt`. So every split after the leading
 * option letters is judged, and a token any split of which leaves the workspace is refused. That
 * refuses the attached `sort -osrc/out.txt` too; the separated `sort -o src/out.txt` is unaffected,
 * and the denial says so. A split with no path material (`a` from `-la`, `escape_link` from
 * `-xCescape_link`) passes the lexical check, so it is refused only when it names a symlink that
 * leads out of the workspace; that keeps `-la` and `-5` working.
 */
function attachedOptionValues(token: string): string[] {
	if (token.startsWith('--') || !token.startsWith('-')) return [];
	const rest = token.slice(1);
	const letters = /^[A-Za-z0-9]+/.exec(rest)?.[0].length ?? 0;
	if (letters === 0) return [rest];
	const values: string[] = [];
	for (let split = 1; split <= letters; split += 1) values.push(rest.slice(split));
	return values;
}

/**
 * The elements of a colon list. `C:/x` stays whole, and so does a URL's `scheme://`, except in
 * `PATH`, where bash really would search `//x`.
 */
function colonElements(value: string, isPath: boolean): string[] {
	const elements: string[] = [];
	const parts = value.split(':');
	for (let index = 0; index < parts.length; index += 1) {
		const part = parts[index] as string;
		const next = parts[index + 1] ?? '';
		if (isDriveAndPath(part, next) || (!isPath && isUrlScheme(part, next))) {
			elements.push(`${part}:${next}`);
			index += 1;
		} else {
			elements.push(part);
		}
	}
	return elements;
}

function isDriveAndPath(part: string, next: string): boolean {
	return /^[A-Za-z]$/.test(part) && /^[\\/]/.test(next);
}

function isUrlScheme(part: string, next: string): boolean {
	return /^[A-Za-z][A-Za-z0-9+.-]*$/.test(part) && next.startsWith('//');
}

function checkCandidate(
	candidate: string,
	root: string,
	realRoot: string,
	canResolveLinks: boolean,
): null | string {
	if (candidate === '' || candidate === '.' || candidate === './') return null;
	if (!isPathWithinWorkspaceRoot(candidate, root)) {
		return `ERROR: bash command references path outside workspace (${root}): ${candidate}`;
	}
	return canResolveLinks ? checkSymlinkContainment(candidate, realRoot) : null;
}

/**
 * Lexical containment says nothing about symlinks: `cat escape_link/config.json` resolves inside
 * the root and is then followed by the kernel to wherever the link points. This reuses the exact
 * realpath walk the structured filesystem tools use (`verifyRealPathWithinRoot`), so `bash` and
 * `read_file` enforce one boundary instead of two that drift apart.
 *
 * Only existing components are resolved, so a not-yet-created output file is not rejected for
 * being absent. The cost is one `existsSync` per ancestor and only until an existing one is
 * found, which for an in-workspace path is almost always the leaf or its parent.
 */
function checkSymlinkContainment(
	candidate: string,
	realRoot: string,
	folder = realRoot,
): null | string {
	const normalized = normalizePosixDrivePath(candidate, process.platform);
	const resolveFn = process.platform === 'win32' ? win32Resolve : resolve;
	let lexical: string;
	try {
		lexical = resolveFn(folder, normalized);
	} catch {
		// A token that cannot even be resolved as a path is not one; leave it to the other checks.
		return null;
	}
	const detail = verifyRealPathWithinRoot(lexical, realRoot);
	if (detail === null) return null;
	const reason = detail.replace(/^ERROR: /, '');
	return `ERROR: bash command references path outside workspace via a symlink (${realRoot}): ${candidate} (${reason})`;
}
