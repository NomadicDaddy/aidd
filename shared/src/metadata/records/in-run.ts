// The in-run half of `aidd records` (records-command-in-aidd-runs). A proven consolidate-features
// run may fold, and may trim one record's notes with a pinned change, from inside itself. Which
// operation is allowed is read from the resolved plan, never from the arguments that asked for it.
// The apply then holds its own claim beside the run's checkout lease (which the run keeps), and
// before writing, and again just before publishing, proves the same run and that no other run is
// active.
import { isDeepStrictEqual } from 'node:util';

import { acquireRecordsApplyClaim } from '../checkout-leases.ts';
import { activeRunIds } from './guards.ts';
import { type CallingRun, type IdentityProbe, provenCallingRun } from './run-identity.ts';
import { type RecordPlan, RecordRefusal } from './types.ts';

const FEATURE_FILE = /^features\/[^/]+\/feature\.json$/u;

function parseObject(text: Buffer | null | string): null | Record<string, unknown> {
	if (text === null) return null;
	try {
		const value: unknown = JSON.parse(text.toString());
		return typeof value === 'object' && value !== null && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

/** Every field but notes and updatedAt is unchanged, and the notes did change. */
function onlyNotesChanged(change: RecordPlan['changes'][number]): boolean {
	const before = parseObject(change.before);
	const after = parseObject(change.after);
	if (before === null || after === null || isDeepStrictEqual(before.notes, after.notes)) {
		return false;
	}
	const { notes: _beforeNotes, updatedAt: _beforeAt, ...beforeRest } = before;
	const { notes: _afterNotes, updatedAt: _afterAt, ...afterRest } = after;
	return isDeepStrictEqual(beforeRest, afterRest);
}

/**
 * Whether the plan is one a consolidation run may apply from inside itself: a fold, or a pinned
 * change that rewrites exactly one record's notes and nothing else.
 * @param plan - The resolved plan.
 * @param pinned - Whether the operation was pinned with `--at`.
 * @returns True for an allowed operation.
 */
export function isConsolidationOperation(plan: RecordPlan, pinned: boolean): boolean {
	if (plan.operation === 'fold') return true;
	if (plan.operation !== 'change' || !pinned || plan.changes.length !== 1) return false;
	const [change] = plan.changes;
	return change !== undefined && FEATURE_FILE.test(change.path) && onlyNotesChanged(change);
}

const sameRun = (a: CallingRun, b: CallingRun | null): boolean =>
	b !== null && a.runId === b.runId && a.pid === b.pid && a.startId === b.startId;

/**
 * Refuse unless the run proven before is proven again, with the same id, pid and start identity,
 * and no other run is active. Checked after the claim is taken and again just before publish.
 * @param projectDir - The project the command writes.
 * @param run - The run proven when the apply began.
 * @param probe - What the proof reads.
 */
export async function requireOnlyCallingRun(
	projectDir: string,
	run: CallingRun,
	probe: IdentityProbe,
): Promise<void> {
	if (!sameRun(run, await provenCallingRun(projectDir, probe))) {
		throw new RecordRefusal(`the calling run ${run.runId} can no longer be proven`);
	}
	const others = (await activeRunIds(projectDir)).filter((id) => id !== run.runId);
	if (others.length > 0) {
		throw new RecordRefusal(`an aidd run is active in this project: ${others.join(', ')}`);
	}
}

/**
 * Hold the in-run apply claim around the work, and release only this apply's own claim, on
 * success or failure. The run's checkout lease is never touched.
 * @param projectDir - The project the command writes.
 * @param work - The apply.
 * @returns What the work returns.
 */
export async function withRecordsApplyClaim<T>(
	projectDir: string,
	work: () => Promise<T>,
): Promise<T> {
	const claim = await acquireRecordsApplyClaim({
		executionDir: projectDir,
		pid: process.pid,
		runId: `records-${crypto.randomUUID()}`,
	});
	if (!claim.acquired) {
		const holder = claim.holder === null ? '' : ` (held by ${claim.holder.runId})`;
		const reason = claim.reason === undefined ? '' : `: ${claim.reason}`;
		throw new RecordRefusal(
			`another records apply is in progress in this run${holder}${reason}`,
		);
	}
	try {
		return await work();
	} finally {
		await claim.release();
	}
}
