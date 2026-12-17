import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { cwd, exit } from 'node:process';

import { COVERAGE_SUMMARY_PATH } from './lib/test-coverage/contracts.ts';
import { TEST_COVERAGE_DIR, TEST_COVERAGE_LCOV_PATH } from './lib/test-coverage/paths.ts';
import {
	createCoverageReport,
	printCoverageReport,
	writeCoverageReport,
} from './lib/test-coverage/report.ts';
import { runEnvFor, takeTestRunLockForGate } from './lib/test-run-lock.ts';

async function runCoverageTests(
	projectRoot: string,
	args: string[],
	runEnv: Record<string, string>,
): Promise<number> {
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
			// The run token lets run-tests prove it was started by this holder (admission.ts).
			env: { ...process.env, ...runEnv }, // allow-env-spread-policy
			stderr: 'inherit',
			stdout: 'inherit',
			windowsHide: true,
		},
	);
	return await coverageProcess.exited;
}

/**
 * The coverage run, which is the gate's `test` step. It holds this checkout's test-run lock from
 * before it removes the old coverage output until its report is written, and run-tests.ts runs the
 * suite under that same ownership (admitted through the run token in its env), sweeping the
 * fixture tree once it starts.
 * So there is one owner throughout, and no gap in which another suite could start, have its
 * coverage output removed, or have its fixtures swept. Beside a suite that is already running it
 * refuses before touching anything.
 *
 * `runTests` runs the suite; a test passes its own to see what holds the lock while it runs.
 */
export async function runTestCoverage(
	projectRoot = cwd(),
	runTests: typeof runCoverageTests = runCoverageTests,
): Promise<number> {
	const lock = await takeTestRunLockForGate(projectRoot);
	if (lock === undefined) return 1;
	try {
		return await runOwnedCoverage(projectRoot, runTests, runEnvFor(lock));
	} finally {
		await lock.release();
	}
}

async function runOwnedCoverage(
	projectRoot: string,
	runTests: typeof runCoverageTests,
	runEnv: Record<string, string>,
): Promise<number> {
	await rm(resolve(projectRoot, TEST_COVERAGE_DIR), { force: true, recursive: true });
	const testExitCode = await runTests(projectRoot, Bun.argv.slice(2), runEnv);
	if (testExitCode !== 0) return testExitCode;

	const report = await createCoverageReport(projectRoot);
	printCoverageReport(report);
	await writeCoverageReport(resolve(projectRoot, COVERAGE_SUMMARY_PATH), report);
	console.log(`LCOV: ${TEST_COVERAGE_LCOV_PATH}`);
	console.log(`Area summary: ${COVERAGE_SUMMARY_PATH}`);
	return report.passed ? 0 : 1;
}

if (import.meta.main) exit(await runTestCoverage());
