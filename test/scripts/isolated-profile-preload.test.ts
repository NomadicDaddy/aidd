import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { ISOLATED_HOME_ENV, isolatedTestEnv } from '../../scripts/lib/test-run/isolated-profile.ts';
import { acquireTestRunLock, markTestRunChild } from '../../scripts/lib/test-run-lock.ts';
import { buildBackendSubprocessEnv } from '../../shared/src/subprocess-env.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// test-suite-never-reads-the-user-config: the preload and backend-child checks, split from
// isolated-profile.test.ts to keep each file under the line cap.

const repoRoot = join(import.meta.dir, '..', '..');

/**
 * Runs the real preload in a `bun test` the lock says the wrapper owns, and reports whether the
 * probe test's body ran. A throwaway root gets its own bunfig pointing at this checkout's preload,
 * and a lock naming this process as the test parent, so the child is wrapper-owned by the same
 * rule the preload applies (Roger #62372, #62380).
 * @param env The environment the child starts with.
 * @returns The child's exit code and stderr, and whether its test body ran.
 */
function runOwnedPreload(env: NodeJS.ProcessEnv): {
	bodyRan: boolean;
	exitCode: number;
	stderr: string;
} {
	const root = testTempDirSync('preload-owned-');
	const preload = join(repoRoot, 'test', 'test-run-lock.preload.ts').replaceAll('\\', '/');
	writeFileSync(join(root, 'bunfig.toml'), `[test]\npreload = ["${preload}"]\n`);
	const sentinel = join(root, 'body-ran.txt').replaceAll('\\', '/');
	writeFileSync(
		join(root, 'probe.test.ts'),
		`import { writeFileSync } from 'node:fs';\nimport { test } from 'bun:test';\ntest('body', () => writeFileSync('${sentinel}', 'ran'));\n`,
	);
	const lock = acquireTestRunLock(root);
	if (lock === undefined) throw new Error('could not take the throwaway root lock');
	try {
		markTestRunChild(root, process.pid);
		const child = Bun.spawnSync([process.execPath, 'test', './probe.test.ts'], {
			cwd: root,
			env,
			stderr: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		});
		return {
			bodyRan: existsSync(sentinel),
			exitCode: child.exitCode,
			stderr: child.stderr.toString(),
		};
	} finally {
		lock.release();
	}
}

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
	test('the preload refuses a wrapper-owned run without the marker, before any test body', () => {
		const env: NodeJS.ProcessEnv = { ...process.env }; // allow-env-spread-policy
		delete env[ISOLATED_HOME_ENV];
		const run = runOwnedPreload(env);
		expect(run.exitCode).toBe(1);
		expect(run.stderr).toContain('marker is missing');
		expect(run.bodyRan).toBe(false);
	}, 30_000);

	test("the preload refuses a marker naming another checkout's profile, before any test body", () => {
		const elsewhere = testTempDirSync('other-profile-');
		const env: NodeJS.ProcessEnv = {
			...process.env, // allow-env-spread-policy
			[ISOLATED_HOME_ENV]: elsewhere,
			HOME: elsewhere,
			USERPROFILE: elsewhere,
		};
		const run = runOwnedPreload(env);
		expect(run.exitCode).toBe(1);
		expect(run.stderr).toContain("not this checkout's profile");
		expect(run.bodyRan).toBe(false);
	}, 30_000);
});
