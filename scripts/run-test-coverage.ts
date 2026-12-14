import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { cwd, exit } from 'node:process';

import { removeTempTree } from '../shared/src/lib/remove-temp-tree.ts';
import { COVERAGE_SUMMARY_PATH } from './lib/test-coverage/contracts.ts';
import { TEST_COVERAGE_DIR, TEST_COVERAGE_LCOV_PATH } from './lib/test-coverage/paths.ts';
import {
	createCoverageReport,
	printCoverageReport,
	writeCoverageReport,
} from './lib/test-coverage/report.ts';
import { readActiveTestRun } from './lib/test-run-lock.ts';
import { sweepOrphanTestTempTrees, testTempRootFor } from './lib/test-temp-root.ts';

async function runCoverageTests(projectRoot: string, args: string[]): Promise<number> {
	const coverageProcess = Bun.spawn(
		[
			process.execPath,
			'scripts/run-tests.ts',
			'--coverage',
			'--coverage-reporter=lcov',
			'--coverage-dir',
			TEST_COVERAGE_DIR,
			// Bun's parallel coverage output underreports executed lines, even after its LCOV
			// traces are merged. Keep the coverage authority in one process; ordinary test runs
			// remain parallel, and smoke:qc caches this slower authoritative result.
			'--serial',
			...args,
		],
		{
			cwd: projectRoot,
			stderr: 'inherit',
			stdout: 'inherit',
			windowsHide: true,
		},
	);
	return await coverageProcess.exited;
}

/**
 * Refuses to start beside another test run of this repository, and otherwise clears what killed
 * runs left behind. This is the gate's `test` step, and both jobs once sat in the gate's own
 * runner; the smokestack runner runs each step as a plain argument list, so they live here.
 *
 * run-tests.ts refuses a concurrent run too, but only once it starts, after the coverage
 * directory below has already been removed from under the other run. A concurrent suite also
 * corrupts shared fixtures, so the gate must fail rather than report tests it did not validate.
 * The sweep is safe only when no suite is running, which the refusal has just established; the
 * [test].preload sweeps at suite start as well, and this is the backstop between runs.
 */
async function prepareCoverageRun(projectRoot: string): Promise<boolean> {
	const active = readActiveTestRun(projectRoot);
	if (active !== undefined) {
		console.error(
			`[FAIL] another bun test is already running (pid ${active.pid}); tests were NOT validated by this run`,
		);
		return false;
	}
	await removeTempTree(testTempRootFor(projectRoot));
	await sweepOrphanTestTempTrees(projectRoot);
	return true;
}

export async function runTestCoverage(projectRoot = cwd()): Promise<number> {
	if (!(await prepareCoverageRun(projectRoot))) return 1;
	await rm(resolve(projectRoot, TEST_COVERAGE_DIR), { force: true, recursive: true });
	const testExitCode = await runCoverageTests(projectRoot, Bun.argv.slice(2));
	if (testExitCode !== 0) return testExitCode;

	const report = await createCoverageReport(projectRoot);
	printCoverageReport(report);
	await writeCoverageReport(resolve(projectRoot, COVERAGE_SUMMARY_PATH), report);
	console.log(`LCOV: ${TEST_COVERAGE_LCOV_PATH}`);
	console.log(`Area summary: ${COVERAGE_SUMMARY_PATH}`);
	return report.passed ? 0 : 1;
}

if (import.meta.main) exit(await runTestCoverage());
