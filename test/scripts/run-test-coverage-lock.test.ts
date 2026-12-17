import { describe, expect, test } from 'bun:test';

import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runTestCoverage } from '../../scripts/run-test-coverage.ts';
import { TEST_COVERAGE_LCOV_PATH } from '../../scripts/lib/test-coverage/paths.ts';
import { acquireTestRunLock, runEnvFor } from '../../scripts/lib/test-run-lock.ts';
import { testTempRootFor } from '../../scripts/lib/test-temp-root.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';

import { testTempDir } from '../_helpers/temp.ts';
import { importPath } from '../_helpers/without-git.ts';

// The gate's test step is `test:coverage`. It owns this checkout's test-run lock from before it
// removes anything until its report is written, and run-tests.ts runs the suite under that same
// ownership. Beside another run it fails before it touches anything that run owns.

const LOCK_MODULE = join(import.meta.dir, '..', '..', 'scripts', 'lib', 'test-run-lock.ts');

async function withErrorsCaptured<T>(body: () => Promise<T>): Promise<[T, string]> {
	const errors: string[] = [];
	const originalError = console.error;
	console.error = (...parts: unknown[]): void => {
		errors.push(parts.join(' '));
	};
	try {
		return [await body(), errors.join('\n')];
	} finally {
		console.error = originalError;
	}
}

/** What a child of this process sees of the lock on `root`: whether it is admitted to this
 * process's run, and whether it could take the lock for itself. */
async function childView(
	root: string,
	env: Record<string, string>,
): Promise<{ acquired: boolean; admitted: string }> {
	const script = [
		`const m = await import(${importPath(LOCK_MODULE)});`,
		`const admission = await m.admitTestProcess(${JSON.stringify(root)}, 'delegate');`,
		`const own = await m.acquireTestRunLock(${JSON.stringify(root)});`,
		"if (own.kind === 'held') await own.run.release();",
		"console.log(JSON.stringify({ acquired: own.kind === 'held', admitted: admission.kind }));",
	].join('\n');
	const child = Bun.spawn([process.execPath, '-e', script], {
		env: { ...process.env, ...env }, // allow-env-spread-policy
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	const stdout = await new Response(child.stdout).text();
	expect(await child.exited).toBe(0);
	return JSON.parse(stdout) as { acquired: boolean; admitted: string };
}

describe('the coverage run and the test-run lock', () => {
	test('beside another run it refuses, and leaves that run its coverage output and fixtures', async () => {
		const root = await testTempDir('aidd-coverage-refusal-');
		const lcov = join(root, TEST_COVERAGE_LCOV_PATH);
		await mkdir(join(lcov, '..'), { recursive: true });
		await writeFile(lcov, 'TN:\n');
		const fixtures = testTempRootFor(root);
		await mkdir(fixtures, { recursive: true });
		await writeFile(join(fixtures, 'live-fixture.txt'), 'in use\n');

		const lock = await acquireTestRunLock(root);
		expect(lock.kind).toBe('held');
		let result: [number, string];
		try {
			result = await withErrorsCaptured(() => runTestCoverage(root));
		} finally {
			if (lock.kind === 'held') await lock.run.release();
		}

		expect(result[0]).toBe(1);
		expect(result[1]).toContain('tests were NOT validated by this run');
		expect(existsSync(lcov)).toBe(true);
		expect(existsSync(join(fixtures, 'live-fixture.txt'))).toBe(true);
		await removeTempTree(fixtures);
	});

	test('it holds the lock from before its cleanup until the suite has finished', async () => {
		const root = await testTempDir('aidd-coverage-owner-');
		const lcov = join(root, TEST_COVERAGE_LCOV_PATH);
		await mkdir(join(lcov, '..'), { recursive: true });
		await writeFile(lcov, 'TN:\n');
		const seen: { lcovGone?: boolean; otherRunStarted?: boolean } = {};

		const code = await runTestCoverage(root, async () => {
			seen.lcovGone = !existsSync(lcov);
			const other = await acquireTestRunLock(root);
			seen.otherRunStarted = other.kind === 'held';
			if (other.kind === 'held') await other.run.release();
			return 1;
		});

		expect(code).toBe(1);
		expect(seen).toEqual({ lcovGone: true, otherRunStarted: false });
		const after = await acquireTestRunLock(root);
		expect(after.kind).toBe('held');
		if (after.kind === 'held') await after.run.release();
	});

	test('the suite it starts is admitted to its run, and no child can take a second one', async () => {
		const root = await testTempDir('aidd-coverage-inherit-');
		const lock = await acquireTestRunLock(root);
		if (lock.kind !== 'held') throw new Error(lock.reason);
		try {
			expect(await childView(root, runEnvFor(lock.run))).toEqual({
				acquired: false,
				admitted: 'admitted',
			});
		} finally {
			await lock.run.release();
		}
		expect(await childView(root, {})).toEqual({ acquired: true, admitted: 'fresh' });
	}, 30_000);
});
