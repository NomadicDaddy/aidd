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

	// Roger #62372 (2): reach the real preload in a run the lock says the wrapper owns, with the
	// marker absent, and prove it refuses before any test body runs. A throwaway root gets its own
	// bunfig pointing at this checkout's preload, and a lock naming this process as the test parent,
	// so the `bun test` it spawns is wrapper-owned by the same rule the preload applies.
	test('the preload refuses a wrapper-owned run without the marker, before any test body', () => {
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
			const env: NodeJS.ProcessEnv = { ...process.env }; // allow-env-spread-policy
			delete env[ISOLATED_HOME_ENV];
			const owned = Bun.spawnSync([process.execPath, 'test', './probe.test.ts'], {
				cwd: root,
				env,
				stderr: 'pipe',
				stdout: 'pipe',
				windowsHide: true,
			});
			expect(owned.exitCode).toBe(1);
			expect(owned.stderr.toString()).toContain('marker is missing');
			expect(existsSync(sentinel)).toBe(false);
		} finally {
			lock.release();
		}
	}, 30_000);
});
