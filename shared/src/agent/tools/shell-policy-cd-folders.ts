/**
 * Where a bash command's relative paths are resolved, for the argument containment check.
 *
 * Bash resolves a relative path after `cd` in the folder it moved to, and it reads a word only
 * after its own quote and backslash removal. The argument check judges each path from the root
 * and from every folder named here, under every backslash reading named here.
 */

import { resolve } from 'node:path';
import { resolve as win32Resolve } from 'node:path/win32';

import { normalizePosixDrivePath } from './shell-policy-paths.ts';

/** A `cd`/`pushd` option word such as `-P`, `-L`, `-e`, `-@` or `-n`, never the folder itself. */
const CD_OPTION = /^-[A-Za-z@]+$/;

/**
 * How many folder readings one command may hold at once. Each ambiguous `cd` can double them, and
 * the folder bash really enters may be any one, so past this the command is refused, never cut.
 */
export const MAX_CD_BRANCHES = 16;

/**
 * Every way bash can read a word whose quoting static expansion has removed: as written (the
 * backslash was quoted), with each backslash escaping the next character, and with every
 * backslash gone. The last is the most common reading, and the one option words are matched on.
 * @param word One expanded word.
 * @returns The distinct readings, the fully unescaped one last.
 */
export function backslashReadings(word: string): string[] {
	if (!word.includes('\\')) return [word];
	const escaped = word.replace(/\\(.)/gs, '$1');
	const removed = word.split('\\').join('');
	const readings = [word];
	for (const reading of [escaped, removed]) {
		if (!readings.includes(reading)) readings.push(reading);
	}
	return readings;
}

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
 * @returns The folders, in command order, or null when the readings pass MAX_CD_BRANCHES.
 */
export function cdFolders(words: readonly string[], realRoot: string): null | string[] {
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
		if (next.size > MAX_CD_BRANCHES) return null;
		currents = [...next];
		folders.push(...currents);
	}
	return folders;
}
