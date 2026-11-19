import { recordStepResult, recordStepSuccess, snapshotStepInputs } from '../../smoke-cache.ts';
import { readTestCoverageFiles } from '../smoke-cache/coverage.ts';
import { TEST_STEP_NAME } from '../smoke-cache/dependencies.ts';
import { snapshotGuardInputs } from './guard-inputs.ts';

/**
 * Run one QC step and publish its cache entry only for the inputs it actually checked.
 *
 * The runner recorded a pass by hashing the dependencies after the command had finished, so an
 * edit made while the step ran was cached as checked: a boundary check passed on one module, the
 * module was changed mid-run to import aidd-cli, and the next run printed CACHED and returned 0
 * while the same check run directly returned 1 (control-panel-cutover-qc final-block clause 2).
 *
 * The declared inputs are snapshotted before the command and re-enumerated after it passes, and
 * the step fails without caching when they differ. The key published is one taken before that
 * second snapshot, never a hash computed after the comparison (Morticia, d12ab536): an edit before
 * it shows in the comparison, and an edit after it leaves the key on what was checked. The test
 * step's key also carries its coverage, read once the run has written it. A step that writes part
 * of its own declared inputs is compared without them (guard-inputs.ts).
 */
export type GuardedOutcome = 'changed' | 'fail' | 'pass';

export async function runGuardedStep(
	projectRoot: string,
	step: string,
	run: () => Promise<number>,
): Promise<{ durationMs: number; exitCode: number; outcome: GuardedOutcome }> {
	const startedAt = Date.now();
	const before = await snapshotGuardInputs(projectRoot, step);
	const exitCode = await run();
	const durationMs = Date.now() - startedAt;
	if (exitCode !== 0) {
		await recordStepResult(projectRoot, step, 'fail', durationMs);
		return { durationMs, exitCode, outcome: 'fail' };
	}
	const coveredFiles =
		step === TEST_STEP_NAME ? await readTestCoverageFiles(projectRoot) : undefined;
	const published = await snapshotStepInputs(projectRoot, step, coveredFiles);
	const after = await snapshotGuardInputs(projectRoot, step);
	if (before !== after) return { durationMs, exitCode, outcome: 'changed' };
	if (published === null) {
		// Not cacheable, or a declared dependency is missing: the record says which, as before.
		await recordStepSuccess(projectRoot, step, durationMs);
	} else {
		const entry = coveredFiles === undefined ? {} : { coveredFiles };
		await recordStepResult(projectRoot, step, 'pass', durationMs, {
			...entry,
			dependencyHash: published,
		});
	}
	return { durationMs, exitCode, outcome: 'pass' };
}
