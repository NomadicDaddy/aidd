import { describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { findHookParityProblems } from '../../scripts/check-hook-parity.ts';
import {
	HOOK as COMMIT_HOOK,
	GUARD_ONLY_COMPANIONS,
	GUARD_ONLY_FILES,
	GUARD_ONLY_SOURCE,
} from '../../scripts/lib/leak-guard/contract.ts';
import { GUARDS, HOOK } from '../../scripts/lib/push-guards/contract.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// The checker's whole value is that it fails on a missing or collapsed file, and a green run against
// the real scripts/smokestack/hooks/ proves only the happy path. Every branch below is driven
// against a synthetic directory.

const INSTALLED = [
	HOOK,
	...GUARDS,
	GUARD_ONLY_SOURCE,
	...GUARD_ONLY_FILES,
	...GUARD_ONLY_COMPANIONS,
];

/** The verdict file, in the form the guard-only hook and its companions all name it. */
const VERDICT = 'v="$(git rev-parse --git-path leak-guard-verdict)"\n';

// What the guard-only hook and the leak guard load from their own folder, in the forms they use,
// and the verdict the guard-only hook and pre-merge-commit write and commit-msg reads.
const LOADS: Record<string, string> = {
	'commit-msg': VERDICT,
	[GUARD_ONLY_SOURCE]: `hooks_dir="$(dirname "$0")"\nbash "$hooks_dir/leak-guard.sh"\n${VERDICT}`,
	'leak-guard.sh': GUARD_ONLY_FILES.filter((file) => file !== 'leak-guard.sh')
		.map((file) => `m="$(dirname "$0")/${file}"\n`)
		.join(''),
	'pre-merge-commit': VERDICT,
};

/** A hooks directory carrying every installed file, before a case perturbs it. */
function hooksDir(): string {
	const owner = join(testTempDirSync('hook-parity-'), 'scripts', 'smokestack', 'hooks');
	mkdirSync(owner, { recursive: true });
	for (const name of INSTALLED)
		writeFileSync(join(owner, name), `# ${name}\n${LOADS[name] ?? ''}`);
	return owner;
}

describe('hook parity checker', () => {
	test('a directory with every installed file reports nothing', () => {
		expect(findHookParityProblems(hooksDir())).toEqual([]);
	});

	test('a guard the hooks source but the folder lacks fails', () => {
		// The hook would be installed without the guard it chains: under `set -euo pipefail` that is
		// not a degraded guard, it is a hook that fails every run.
		const owner = hooksDir();
		rmSync(join(owner, GUARDS[0]!));
		const problems = findHookParityProblems(owner);
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain(GUARDS[0]!);
		expect(problems[0]).toContain('ensureHistoryGuard installs it');
	});

	test('the leak guard decoder is one of the installed files', () => {
		// leak-guard.sh reads binary-reported files with leak-guard-decode.sh beside it. The old
		// scaffold copy shipped the guard without it, so a project guarded from that copy could not
		// read such a file.
		expect(GUARD_ONLY_FILES).toContain('leak-guard-decode.sh');
		const owner = hooksDir();
		rmSync(join(owner, 'leak-guard-decode.sh'));
		expect(findHookParityProblems(owner)).toHaveLength(1);
	});

	test('a missing directory fails rather than passing vacuously', () => {
		const problems = findHookParityProblems(join(hooksDir(), '..', 'nope'));
		expect(problems).toHaveLength(INSTALLED.length);
	});

	test('the guard-only variant collapsed onto pre-commit fails — the destination-name collision', () => {
		// From 2026-08-09 ensureHistoryGuard copied pre-commit-leak-guard-only over the full
		// pre-commit and staged it, in this repository and every other .aidd-carrying one. Both
		// variants carry the marker that copy is guarded by, so nothing refused it. The collision is
		// on the DESTINATION name, and only this case looks at destinations.
		const owner = hooksDir();
		writeFileSync(join(owner, COMMIT_HOOK), readFileSync(join(owner, GUARD_ONLY_SOURCE)));
		const problems = findHookParityProblems(owner);
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain('byte-identical');
		expect(problems[0]).toContain(COMMIT_HOOK);
		expect(problems[0]).toContain(GUARD_ONLY_SOURCE);
	});

	test('a richer pre-commit that merely shares the marker passes', () => {
		// The healthy state, and the reason the check is byte-identity rather than a marker test: the
		// full hook chains the same guard by the same line, so any marker-based check sees the two
		// files as the same file.
		const owner = hooksDir();
		writeFileSync(join(owner, COMMIT_HOOK), `# ${GUARD_ONLY_SOURCE}\nbun run check:licenses\n`);
		expect(findHookParityProblems(owner)).toEqual([]);
	});
});

// aidd-history-guard, "Guard-only commit hook can run" criterion 1: the list ensureHistoryGuard
// installs with the guard-only hook is held to what that hook loads, so a smokestack delivery that
// adds a module fails here instead of in every project aidd guards.
describe('hook parity: the guard-only file list follows what the hook loads', () => {
	test('the pinned hooks load exactly the installed list', () => {
		expect(
			findHookParityProblems(
				join(import.meta.dir, '..', '..', 'scripts', 'smokestack', 'hooks'),
			),
		).toEqual([]);
	});

	test('a module the leak guard loads by assignment, and the list lacks, fails', () => {
		const owner = hooksDir();
		const guard = join(owner, 'leak-guard.sh');
		writeFileSync(
			guard,
			`${readFileSync(guard, 'utf8')}extra="$(dirname "$0")/leak-guard-extra.sh"\n`,
		);
		const problems = findHookParityProblems(owner);
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain('leak-guard-extra.sh');
		expect(problems[0]).toContain('does not install it');
	});

	test('a listed file nothing loads fails', () => {
		const owner = hooksDir();
		writeFileSync(join(owner, 'leak-guard.sh'), '# leak-guard.sh\n');
		const problems = findHookParityProblems(owner);
		expect(problems).toHaveLength(GUARD_ONLY_FILES.length - 1);
		expect(problems.every((problem) => problem.includes('never loads it'))).toBe(true);
	});

	test("the project's own .githooks hook, the folder variable and comments are not references", () => {
		const owner = hooksDir();
		const wrapper = join(owner, GUARD_ONLY_SOURCE);
		writeFileSync(
			wrapper,
			`${readFileSync(wrapper, 'utf8')}first_hook=".githooks/pre-commit-first"\nown=".githooks/$(basename "$0")"\n# bash "$hooks_dir/leak-guard-old.sh"\n`,
		);
		expect(findHookParityProblems(owner)).toEqual([]);
	});
});

// aidd-history-guard, "Commit-msg companion" criterion 3: the hooks installed beside the
// guard-only pre-commit are exactly the other commit hooks that share its verdict file, both ways.
describe('hook parity: the commit hooks that share the guard-only pre-commit verdict', () => {
	const pinned = join(import.meta.dir, '..', '..', 'scripts', 'smokestack', 'hooks');

	test('commit-msg and pre-merge-commit are both, and an installer lacking either fails', () => {
		expect(findHookParityProblems(pinned)).toEqual([]);
		for (const hook of ['commit-msg', 'pre-merge-commit']) {
			expect(GUARD_ONLY_COMPANIONS).toContain(hook);
			const others = GUARD_ONLY_COMPANIONS.filter((companion) => companion !== hook);
			const problems = findHookParityProblems(pinned, others);
			expect(problems).toHaveLength(1);
			expect(problems[0]).toContain(`hooks/${hook} `);
			expect(problems[0]).toContain('does not install it');
		}
	});

	test('a later commit hook that reads the verdict, and the list lacks, fails', () => {
		const owner = hooksDir();
		writeFileSync(join(owner, 'post-commit'), `# post-commit\n${VERDICT}`);
		const problems = findHookParityProblems(owner);
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain('post-commit');
		expect(problems[0]).toContain('does not install it');
	});

	test('a listed hook that only mentions the verdict in a comment reads nothing, and fails', () => {
		const owner = hooksDir();
		writeFileSync(join(owner, 'commit-msg'), `# commit-msg\n# ${VERDICT}`);
		const problems = findHookParityProblems(owner);
		expect(problems).toHaveLength(2);
		expect(problems[0]).toContain('shares no file');
		expect(problems[1]).toContain('commit-msg — it does not contain');
	});

	test('a reference-transaction hook that reads the verdict, and the list lacks, fails', () => {
		const owner = hooksDir();
		writeFileSync(join(owner, 'reference-transaction'), `# reference-transaction\n${VERDICT}`);
		const problems = findHookParityProblems(owner);
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain('reference-transaction');
	});

	test('a verdict renamed in every hook fails, though they still share one file', () => {
		// The installer finds the verdict by its exact text, so the rename would install nothing.
		const owner = hooksDir();
		for (const name of [GUARD_ONLY_SOURCE, ...GUARD_ONLY_COMPANIONS]) {
			const path = join(owner, name);
			writeFileSync(
				path,
				readFileSync(path, 'utf8').replace('leak-guard-verdict', 'leak-guard-outcome'),
			);
		}
		const problems = findHookParityProblems(owner);
		expect(problems).toHaveLength(1 + GUARD_ONLY_COMPANIONS.length);
		expect(problems.every((problem) => problem.includes('does not contain'))).toBe(true);
	});
});
