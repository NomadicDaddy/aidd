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
 * is nothing left to compare, so two assertions remain:
 *   1. Every file `ensureHistoryGuard` installs exists in `scripts/smokestack/hooks/` — a hook copied
 *      without a guard it sources fails on first run under `set -euo pipefail`.
 *   2. A hook installed under a DIFFERENT name has not collapsed into the file it lands on.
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
	GUARD_ONLY_FILES,
	GUARD_ONLY_SOURCE,
} from './lib/leak-guard/contract.ts';
import { GUARDS, HOOK } from './lib/push-guards/contract.ts';

const ROOT = resolve(import.meta.dir, '..');
const OWNER = resolve(ROOT, 'scripts', 'smokestack', 'hooks');

/**
 * Exactly what ensureHistoryGuard copies out of the source: both hooks and the guards they source.
 *
 * Taken from the two contract modules rather than listed here, so adding a guard to a hook adds it
 * to this gate in the same change. A restated list would go stale the first time one of them grew.
 */
const INSTALLED = [HOOK, ...GUARDS, GUARD_ONLY_SOURCE, ...GUARD_ONLY_FILES];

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

export function findHookParityProblems(ownerDir: string): string[] {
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
