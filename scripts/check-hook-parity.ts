#!/usr/bin/env bun
/**
 * check-hook-parity.ts
 *
 * Enforces: every file `ensureHistoryGuard` installs exists in `scripts/smokestack/hooks/`, and the
 * guard-only commit hook it installs has not overwritten the full one there.
 *
 * `ensureHistoryGuard` installs a project's hooks from aidd's own pinned copy of smokestack's managed
 * hooks, the folder the fleet sync holds byte-identical with smokestack. Until 2026-11-06 it read a
 * separate scaffolding/.githooks copy instead, and this gate held the two byte-identical. That copy
 * drifted anyway: its leak guard sourced a decoder the scaffold never shipped. With one source there
 * is nothing left to compare, so three assertions remain:
 *   1. Every file `ensureHistoryGuard` installs exists in `scripts/smokestack/hooks/` — a hook copied
 *      without a guard it sources fails on first run under `set -euo pipefail`.
 *   2. A hook installed under a DIFFERENT name has not collapsed into the file it lands on.
 *   3. The guard-only hook's file list is exactly the files that hook loads from its own folder.
 *   4. The hooks installed beside it are exactly the other commit hooks that share its verdict file.
 *
 * Assertion 2 exists because one file does not keep its name on install: `pre-commit-leak-guard-only`
 * lands as `pre-commit`. From 2026-08-09 `ensureHistoryGuard` wrote it over the full hook in every
 * `.aidd`-carrying project — including this one — because the only test guarding that copy is a
 * marker both variants carry. The collision is on the DESTINATION name, so that is what is compared.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { exit } from 'node:process';

import {
	HOOK as COMMIT_HOOK,
	GUARD_ONLY_COMPANIONS,
	GUARD_ONLY_FILES,
	GUARD_ONLY_SOURCE,
	GUARD_ONLY_VERDICT,
} from './lib/leak-guard/contract.ts';
import { GUARDS, HOOK } from './lib/push-guards/contract.ts';

const ROOT = resolve(import.meta.dir, '..');
const OWNER = resolve(ROOT, 'scripts', 'smokestack', 'hooks');

/**
 * Exactly what ensureHistoryGuard copies out of the source: the hooks and the guards they source.
 *
 * Taken from the two contract modules rather than listed here, so adding a guard to a hook adds it
 * to this gate in the same change. A restated list would go stale the first time one of them grew.
 */
const INSTALLED = [
	HOOK,
	...GUARDS,
	GUARD_ONLY_SOURCE,
	...GUARD_ONLY_FILES,
	...GUARD_ONLY_COMPANIONS,
];

/**
 * The other hooks git runs to make a commit: pre-merge-commit in place of pre-commit, for a merge it
 * finishes by itself, and the rest after either, the ref update's included.
 */
const OTHER_COMMIT_HOOKS = [
	'pre-merge-commit',
	'prepare-commit-msg',
	'commit-msg',
	'reference-transaction',
	'post-commit',
];

/**
 * The installs where the delivered file does not keep its name, source -> destination. A source and
 * its destination are two different files that must stay two different files.
 */
const RENAMED_ON_INSTALL = [{ destination: COMMIT_HOOK, source: GUARD_ONLY_SOURCE }];

const read = (dir: string, name: string): Buffer | null => {
	try {
		return readFileSync(join(dir, name));
	} catch {
		return null;
	}
};

/**
 * @param companions the hooks installed beside the guard-only pre-commit; overridable so a test can
 *   judge the installer as it stood before each of them was added.
 */
export function findHookParityProblems(
	ownerDir: string,
	companions: readonly string[] = GUARD_ONLY_COMPANIONS,
): string[] {
	const problems: string[] = [];

	for (const name of INSTALLED) {
		if (read(ownerDir, name) === null) {
			problems.push(
				`scripts/smokestack/hooks/${name} — missing, but ensureHistoryGuard installs it. Under \`set -euo pipefail\` a hook whose guard was never delivered fails every run.`,
			);
		}
	}

	for (const { destination, source } of RENAMED_ON_INSTALL) {
		const installed = read(ownerDir, destination);
		// Nothing installed under that name yet, so there is nothing to have overwritten. Whether the
		// destination ought to exist is check:fleet-hook-wiring's question, not this gate's.
		if (installed === null) continue;
		const delivered = read(ownerDir, source);
		if (delivered !== null && installed.equals(delivered)) {
			problems.push(
				`scripts/smokestack/hooks/${destination} — byte-identical to scripts/smokestack/hooks/${source}, which ensureHistoryGuard installs over it. The richer hook has been overwritten by the lesser one; restore ${destination} from git history. The marker both variants carry cannot tell them apart, so nothing else will notice.`,
			);
		}
	}

	problems.push(...findGuardListProblems(ownerDir));
	problems.push(...findCompanionProblems(ownerDir, companions));
	return problems;
}

/**
 * A file a hook runs from its own folder: `bash "$hooks_dir/x"` in the wrapper, and
 * `x="$(dirname "$0")/x"` in the leak guard and its modules. The name stops at the closing quote,
 * so `hooks_dir="$(dirname "$0")"` and a project's own `.githooks/…` hook are not references.
 */
const LOCAL_REFERENCE = /"\$hooks_dir\/(\w[\w.-]*)"|\$\(dirname "\$0"\)\/(\w[\w.-]*)"/g;

/** A file a hook names in the git directory: `git rev-parse --git-path <name>`. */
const GIT_PATH = /git rev-parse --git-path ([\w.-]+)/g;

/** A hook's lines that are not comments, so a reference only described is not counted. */
function code(ownerDir: string, name: string): string {
	return (read(ownerDir, name)?.toString('utf8') ?? '')
		.split('\n')
		.filter((line) => !line.trimStart().startsWith('#'))
		.join('\n');
}

function localReferences(ownerDir: string, name: string): string[] {
	return [...code(ownerDir, name).matchAll(LOCAL_REFERENCE)].map(
		(match) => match[1] ?? match[2] ?? '',
	);
}

function gitPaths(ownerDir: string, name: string): string[] {
	return [...code(ownerDir, name).matchAll(GIT_PATH)].map((match) => match[1] ?? '');
}

/**
 * Assertion 4: the hooks installed beside the guard-only pre-commit are exactly the other pinned
 * commit hooks that name a git-directory file the guard-only hook names. commit-msg reads the verdict
 * it writes; without commit-msg installed, a killed pre-commit still lets its commit through.
 * pre-merge-commit writes the same verdict for a clean merge; without it, commit-msg refuses every
 * one (aidd-history-guard, "Commit-msg companion" 3). Nothing loads these hooks by path, because git
 * runs them, so assertion 3 cannot see them.
 */
function findCompanionProblems(ownerDir: string, companions: readonly string[]): string[] {
	if (read(ownerDir, GUARD_ONLY_SOURCE) === null) return [];
	const written = new Set(gitPaths(ownerDir, GUARD_ONLY_SOURCE));
	const needed = OTHER_COMMIT_HOOKS.filter((hook) =>
		gitPaths(ownerDir, hook).some((path) => written.has(path)),
	);
	const problems = needed
		.filter((hook) => !companions.includes(hook))
		.map(
			(hook) =>
				`scripts/smokestack/hooks/${hook} — git runs it to make a commit and it shares the verdict file ${GUARD_ONLY_SOURCE} writes, but ensureHistoryGuard does not install it (COMMIT_COMPANIONS). A killed pre-commit then lets its commit through, or a clean merge is refused.`,
		);
	for (const hook of companions) {
		if (!needed.includes(hook)) {
			problems.push(
				`scripts/smokestack/hooks/${hook} — ensureHistoryGuard installs it (COMMIT_COMPANIONS), but it shares no file ${GUARD_ONLY_SOURCE} writes.`,
			);
		}
	}
	// The installer finds the verdict by this exact text, in the pre-commit to decide whether to
	// install and in a companion to know it as ours; a rewording would install nothing, silently.
	for (const hook of [GUARD_ONLY_SOURCE, ...companions]) {
		if (read(ownerDir, hook) !== null && !code(ownerDir, hook).includes(GUARD_ONLY_VERDICT)) {
			problems.push(
				`scripts/smokestack/hooks/${hook} — it does not contain \`${GUARD_ONLY_VERDICT}\`, the text ensureHistoryGuard finds the verdict by (COMMIT_VERDICT), so no companion would be installed.`,
			);
		}
	}
	return problems;
}

/**
 * Assertion 3: the guard-only hook's file list is exactly what that hook loads from its own folder,
 * followed through each file it loads in turn. One it lacks stops every commit in a project aidd
 * guards (aidd-history-guard, "Guard-only commit hook can run" 1); one nothing loads is
 * delivered for nothing. Read from the pinned copies, so a smokestack delivery that changes what
 * the hooks load fails here until the list follows.
 */
function findGuardListProblems(ownerDir: string): string[] {
	// A missing wrapper is assertion 1's problem, and leaves nothing here to compare.
	if (read(ownerDir, GUARD_ONLY_SOURCE) === null) return [];
	const loaded = new Set<string>();
	const pending = [GUARD_ONLY_SOURCE];
	for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
		for (const file of localReferences(ownerDir, name)) {
			if (loaded.has(file)) continue;
			loaded.add(file);
			pending.push(file);
		}
	}
	const listed = new Set(GUARD_ONLY_FILES);
	const problems = [...loaded]
		.filter((file) => !listed.has(file))
		.map(
			(file) =>
				`scripts/smokestack/hooks/${file} — ${GUARD_ONLY_SOURCE} loads it, but ensureHistoryGuard does not install it (COMMIT_GUARDS). The installed hook stops every commit without it.`,
		);
	for (const file of GUARD_ONLY_FILES) {
		if (!loaded.has(file)) {
			problems.push(
				`scripts/smokestack/hooks/${file} — ensureHistoryGuard installs it (COMMIT_GUARDS), but ${GUARD_ONLY_SOURCE} never loads it.`,
			);
		}
	}
	return problems;
}

export function runHookParity(): number {
	const problems = findHookParityProblems(OWNER);

	if (problems.length > 0) {
		console.error('[FAIL] The hooks ensureHistoryGuard installs are not all in place:\n');
		for (const p of problems) console.error(`  - ${p}`);
		console.error(
			`\n${problems.length} problem(s). shared/src/metadata/history-guard.ts installs from scripts/smokestack/hooks/.`,
		);
		return 1;
	}

	console.log(
		`[OK] check:hook-parity — ${INSTALLED.length} installed file(s) present in scripts/smokestack/hooks/.`,
	);
	return 0;
}

if (import.meta.main) exit(runHookParity());
