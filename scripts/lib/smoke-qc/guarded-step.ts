import { recordStepResult, recordStepSuccess, snapshotStepInputs } from '../../smoke-cache.ts';

/**
 * Run one QC step and publish its cache entry only for the inputs it actually checked.
 *
 * The runner recorded a pass by hashing the dependencies after the command had finished, so an
 * edit made while the step ran was cached as checked: a boundary check passed on one module, the
 * module was changed mid-run to import aidd-cli, and the next run printed CACHED and returned 0
 * while the same check run directly returned 1 (audit QC-PIPELINE 1793577526). The inputs are now
 * snapshotted before the command and re-enumerated after it passes. If membership or contents
 * moved, the step fails with an inputs-changed diagnostic and no passing entry is written.
 */
export type GuardedOutcome = 'changed' | 'fail' | 'pass';

export async function runGuardedStep(
	projectRoot: string,
	step: string,
	run: () => Promise<number>,
): Promise<{ durationMs: number; exitCode: number; outcome: GuardedOutcome }> {
	const before = await snapshotStepInputs(projectRoot, step);
	const startedAt = Date.now();
	const exitCode = await run();
	const durationMs = Date.now() - startedAt;
	if (exitCode !== 0) {
		await recordStepResult(projectRoot, step, 'fail', durationMs);
		return { durationMs, exitCode, outcome: 'fail' };
	}
	const after = await snapshotStepInputs(projectRoot, step);
	if (before !== after) return { durationMs, exitCode, outcome: 'changed' };
	await recordStepSuccess(projectRoot, step, durationMs);
	return { durationMs, exitCode, outcome: 'pass' };
}
