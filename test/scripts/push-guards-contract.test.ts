import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { AIDD_ROOT, GUARDS, HOOK, MARKER } from '../../scripts/lib/push-guards/contract.ts';

// An installer copies a hook outward and, separately, a list of guard files. Nothing links the
// two: the hook is shell, the list is TypeScript, and a change to one compiles and passes review
// without the other. That gap has already been exercised once. `feat(release): require screenshot
// artifacts for tags` taught .githooks/pre-push to call screenshot-guard.sh and did not touch the
// installer, so every repository the installer touched afterwards received a hook invoking a file
// that was never delivered. The hook runs under `set -euo pipefail`, so the result is not a guard
// that skips a check — it is a repository whose every push fails.
//
// These tests read the actual hook body rather than restating it, because a restatement is one
// more copy to keep in sync and would drift the same way.
const HOOKS_DIR = join(AIDD_ROOT, 'scripts', 'smokestack', 'hooks');
const hookBody = readFileSync(join(HOOKS_DIR, HOOK), 'utf8');

/**
 * Every guard the hook invokes, read out of the hook itself.
 *
 * The hook calls them as `bash "$hooks_dir/<name>.sh"`, so the sibling-path form is the signal —
 * it is what distinguishes a guard the installer must deliver from an ordinary command. A guard
 * referenced any other way would not be found here, which is deliberate: the installer can only
 * promise to carry files the hook resolves relative to itself.
 */
const referencedGuards = [...hookBody.matchAll(/\$hooks_dir\/([A-Za-z0-9._-]+\.sh)/g)].map(
	(m) => m[1]!,
);

describe('push-guards contract', () => {
	test('the hook chains at least one guard', () => {
		// Guards against the regex silently matching nothing after a hook rewrite, which would make
		// every assertion below vacuously true.
		expect(referencedGuards.length).toBeGreaterThan(0);
	});

	test('every guard the hook invokes is one the installer carries', () => {
		const missing = referencedGuards.filter((g) => !GUARDS.includes(g));
		expect(missing).toEqual([]);
	});

	test('every guard the installer carries exists to be copied', () => {
		const absent = GUARDS.filter((g) => !existsSync(join(HOOKS_DIR, g)));
		expect(absent).toEqual([]);
	});

	test('the installer carries no guard the hook never invokes', () => {
		// Not cosmetic: an unreferenced guard is dead weight the installer stages into every
		// repository in the fleet, and its presence reads as coverage that nothing actually runs.
		const orphans = GUARDS.filter((g) => !referencedGuards.includes(g));
		expect(orphans).toEqual([]);
	});

	test('the marker the installer recognises is present in the hook it installs', () => {
		// If these drift apart the installer stops recognising its own hook and refuses every
		// repository it previously installed into, reporting them all as foreign.
		expect(hookBody).toContain(MARKER);
	});

	test('the hook hands every guard the refs, from one file it wrote itself', () => {
		// git delivers the ref updates on stdin exactly once. A guard started without them reads
		// what is left, checks nothing and exits 0, which looks like a guard that found no problem.
		// They come from a file and not a pipe: a guard may end without reading them, and pipefail
		// then refused the push for the broken pipe (smokestack 1.6.2).
		expect(hookBody).toContain('printf \'%s\\n\' "$refs" > "$refs_file"');
		const calls = hookBody.split('\n').filter((line) => line.includes('bash "$hooks_dir/'));
		expect(calls).toHaveLength(referencedGuards.length);
		for (const call of calls) expect(call).toMatch(/^bash "\$hooks_dir\/.* < "\$refs_file"$/u);
	});
});
