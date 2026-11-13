import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { recordStepResult, recordStepSuccess, snapshotStepInputs } from '../../smoke-cache.ts';
import { readTestCoverageFiles } from '../smoke-cache/coverage.ts';
import { TEST_STEP_NAME } from '../smoke-cache/dependencies.ts';

/**
 * Run one QC step and publish its cache entry only for the inputs it actually checked.
 *
 * The runner recorded a pass by hashing the dependencies after the command had finished, so an
 * edit made while the step ran was cached as checked: a boundary check passed on one module, the
 * module was changed mid-run to import aidd-cli, and the next run printed CACHED and returned 0
 * while the same check run directly returned 1 (audit QC-PIPELINE 1793577526).
 *
 * The declared inputs are snapshotted before the command and re-enumerated after it passes. The
 * test step's source enters its key only through the coverage read after the run, so for it each
 * covered file must also be untouched since the step started: one modified, created or removed
 * during the run means the pass covers content the tests never ran against. The key that was
 * compared is the key published, never one computed again afterwards (Morticia, d12ab536).
 */
export type GuardedOutcome = 'changed' | 'fail' | 'pass';

/** Windows can stamp a write up to one clock tick (~16 ms) early, so allow a little before start. */
const MTIME_SLACK_MS = 50;

async function coveredChangedSince(
	root: string,
	covered: string[],
	since: number,
): Promise<boolean> {
	for (const file of covered) {
		try {
			if ((await stat(join(root, file))).mtimeMs >= since - MTIME_SLACK_MS) return true;
		} catch {
			return true;
		}
	}
	return false;
}

/** The test step's key with its coverage, or null when a covered file moved during the run. */
async function testStepKey(
	root: string,
	startedAt: number,
): Promise<{ coveredFiles: string[]; dependencyHash: string } | null> {
	const coveredFiles = await readTestCoverageFiles(root);
	const dependencyHash = await snapshotStepInputs(root, TEST_STEP_NAME, coveredFiles);
	if (dependencyHash === null) return null;
	if (await coveredChangedSince(root, coveredFiles, startedAt)) return null;
	return { coveredFiles, dependencyHash };
}

export async function runGuardedStep(
	projectRoot: string,
	step: string,
	run: () => Promise<number>,
): Promise<{ durationMs: number; exitCode: number; outcome: GuardedOutcome }> {
	const startedAt = Date.now();
	const before = await snapshotStepInputs(projectRoot, step);
	const exitCode = await run();
	const durationMs = Date.now() - startedAt;
	if (exitCode !== 0) {
		await recordStepResult(projectRoot, step, 'fail', durationMs);
		return { durationMs, exitCode, outcome: 'fail' };
	}
	const after = await snapshotStepInputs(projectRoot, step);
	const changed = { durationMs, exitCode, outcome: 'changed' as const };
	if (before !== after) return changed;
	if (step === TEST_STEP_NAME) {
		const published = await testStepKey(projectRoot, startedAt);
		if (published === null) return changed;
		await recordStepResult(projectRoot, step, 'pass', durationMs, published);
	} else if (after === null) {
		// Not cacheable, or a declared dependency is missing: the record says which, as before.
		await recordStepSuccess(projectRoot, step, durationMs);
	} else {
		await recordStepResult(projectRoot, step, 'pass', durationMs, { dependencyHash: after });
	}
	return { durationMs, exitCode, outcome: 'pass' };
}
