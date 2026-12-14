import { describe, expect, test } from 'bun:test';

import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runTestCoverage } from '../../scripts/run-test-coverage.ts';
import { TEST_COVERAGE_LCOV_PATH } from '../../scripts/lib/test-coverage/paths.ts';
import { acquireTestRunLock } from '../../scripts/lib/test-run-lock.ts';
import { testTempRootFor } from '../../scripts/lib/test-temp-root.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';

import { testTempDir } from '../_helpers/temp.ts';

// The gate's test step is `test:coverage`. Beside another test run of the same checkout it must
// fail before it touches anything that run owns: its coverage output and its fixture tree.
describe('the coverage run beside another test run', () => {
	test('refuses, and leaves the other run its coverage output and fixtures', async () => {
		const root = await testTempDir('aidd-coverage-refusal-');
		const lcov = join(root, TEST_COVERAGE_LCOV_PATH);
		await mkdir(join(lcov, '..'), { recursive: true });
		await writeFile(lcov, 'TN:\n');
		const fixtures = testTempRootFor(root);
		await mkdir(fixtures, { recursive: true });
		await writeFile(join(fixtures, 'live-fixture.txt'), 'in use\n');

		const lock = acquireTestRunLock(root);
		expect(lock).toBeDefined();
		const errors: string[] = [];
		const originalError = console.error;
		console.error = (...parts: unknown[]): void => {
			errors.push(parts.join(' '));
		};
		try {
			expect(await runTestCoverage(root)).toBe(1);
		} finally {
			console.error = originalError;
			lock?.release();
		}

		expect(errors.join('\n')).toContain('tests were NOT validated by this run');
		expect(existsSync(lcov)).toBe(true);
		expect(existsSync(join(fixtures, 'live-fixture.txt'))).toBe(true);
		await removeTempTree(fixtures);
	});
});
