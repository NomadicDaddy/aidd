import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { ISOLATED_HOME_ENV, isolatedTestEnv } from '../../scripts/lib/test-run/isolated-profile.ts';
import { buildBackendSubprocessEnv } from '../../shared/src/subprocess-env.ts';
import { runPreloadChild } from '../_helpers/preload-run.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// test-suite-never-reads-the-user-config: the preload and backend-child checks, split from
// isolated-profile.test.ts to keep each file under the line cap. The child runs the real preload
// on a throwaway root (test/_helpers/preload-run.ts), owned through that root's own run.

describe('the isolated profile at its edges', () => {
	// Roger #62372 (3): a backend CLI a test spawns gets its env from subprocess-env.ts, which forwards
	// XDG_CONFIG_HOME for config discovery; built from the isolated env, it points into the profile.
	test('a backend child built from the isolated env looks for config inside the profile', () => {
		const env = isolatedTestEnv(
			{ PATH: '/usr/bin', XDG_CONFIG_HOME: 'D:/operator-home/.config' },
			'D:/tmp/profile',
		);
		const backend = buildBackendSubprocessEnv({}, env);
		expect(backend.XDG_CONFIG_HOME).toBe(join('D:/tmp/profile', 'XDG_CONFIG_HOME'));
		expect(backend.XDG_CACHE_HOME).toBe(join('D:/tmp/profile', 'XDG_CACHE_HOME'));
	});

	// Both cases carry no withheld variable: under the wrapper the profile alone must be right.
	test('the preload refuses a wrapper-owned run without the marker, before any test body', async () => {
		const env: NodeJS.ProcessEnv = { ...process.env }; // allow-env-spread-policy
		delete env[ISOLATED_HOME_ENV];
		const run = await runPreloadChild({ env, mode: 'owned' });
		expect(run.exitCode).toBe(1);
		expect(run.stderr).toContain('marker is missing');
		expect(run.bodyRan).toBe(false);
	}, 30_000);

	test("the preload refuses a marker naming another checkout's profile, before any test body", async () => {
		const elsewhere = testTempDirSync('other-profile-');
		const env: NodeJS.ProcessEnv = {
			...process.env, // allow-env-spread-policy
			[ISOLATED_HOME_ENV]: elsewhere,
			HOME: elsewhere,
			USERPROFILE: elsewhere,
		};
		const run = await runPreloadChild({ env, mode: 'owned' });
		expect(run.exitCode).toBe(1);
		expect(run.stderr).toContain("not this checkout's profile");
		expect(run.bodyRan).toBe(false);
	}, 30_000);

	// The direct path, end to end: with no lock on its root, a `bun test` given a key is refused by
	// the preload before its body runs (Roger #62365, Morticia #62367).
	test('the preload refuses a direct bun test that would see a key, before any test body', async () => {
		const env: NodeJS.ProcessEnv = { ...process.env, XAI_API_KEY: 'decoy-not-a-key' }; // allow-env-spread-policy
		delete env[ISOLATED_HOME_ENV];
		const run = await runPreloadChild({ env, mode: 'direct' });
		expect(run.exitCode).toBe(1);
		expect(run.stderr).toContain('would inherit XAI_API_KEY');
		expect(run.bodyRan).toBe(false);
	}, 30_000);
});
