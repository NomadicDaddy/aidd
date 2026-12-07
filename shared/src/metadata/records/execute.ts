import { acquireCheckoutLease } from '../checkout-leases.ts';
import { requireExpectations, requireNoActiveRun, requireUnchangedOnDisk } from './guards.ts';
import { nodePublishIo, publishChanges, type PublishIo, type RestoreIo } from './publish.ts';
import { type ProjectSnapshot, requireSnapshotCurrent } from './snapshot.ts';
import {
	createArchive,
	nothingCreated,
	removeCreated,
	stageChanges,
	type StageWrite,
	writeArchive,
} from './staging.ts';
import { RecordCleanupIncomplete, type RecordPlan, RecordRefusal } from './types.ts';
import { type PlanValidation, requireValid, validatePlan } from './validate.ts';

export interface ExecuteOptions {
	/** Write the change. Without it the plan is checked and printed, and nothing is written. */
	apply: boolean;
	/** The archive folder the plan was made for, `.aidd`-relative. */
	archive: string;
	/** Called after staging and before publishing; a test seam for a run appearing late. */
	beforePublish?: () => Promise<void>;
	/** The sha256 (or `absent`) the caller read for each file, by `.aidd`-relative path. */
	expect: Map<string, string>;
	io?: { restore?: RestoreIo; writeStage?: StageWrite } & PublishIo;
}

export interface ExecuteResult {
	applied: boolean;
	validation: PlanValidation;
}

/**
 * Everything that must hold before a byte is written, rechecked once more just before publish: no
 * run, the planned files as read, and every other input validation used (all records, the roadmap
 * and the ledger) unchanged since the plan was validated.
 */
async function preconditions(snapshot: ProjectSnapshot, plan: RecordPlan): Promise<void> {
	await requireNoActiveRun(snapshot.projectDir);
	await requireUnchangedOnDisk(snapshot.metadataDir, plan.changes);
	await requireSnapshotCurrent(snapshot);
}

/**
 * Archive and stage. If anything stops it, what this apply created is removed, and only that. The
 * failure that stopped it is always what is thrown; anything the cleanup couldn't remove rides on
 * it as RecordCleanupIncomplete, whose `cause` is that failure.
 */
async function archiveAndStage(
	snapshot: ProjectSnapshot,
	plan: RecordPlan,
	options: ExecuteOptions,
): Promise<void> {
	const created = nothingCreated();
	try {
		await createArchive(snapshot.metadataDir, options.archive, created);
		await writeArchive(snapshot.metadataDir, options.archive, plan);
		await stageChanges(snapshot.metadataDir, plan.changes, created, options.io?.writeStage);
		await options.beforePublish?.();
		await preconditions(snapshot, plan);
	} catch (error) {
		const leftovers = await removeCreated(snapshot.metadataDir, options.archive, created);
		if (leftovers.length > 0) throw new RecordCleanupIncomplete(error, leftovers);
		throw error;
	}
}

/**
 * Hold the project's checkout lease, the one every run that may write the project takes before
 * its first write. While it is held no run can begin and no second apply can enter, so the checks
 * made under it still hold at publish.
 */
async function withCheckoutLease<T>(projectDir: string, work: () => Promise<T>): Promise<T> {
	const lease = await acquireCheckoutLease({
		executionDir: projectDir,
		pid: process.pid,
		runId: `records-${crypto.randomUUID()}`,
	});
	if (!lease.acquired) {
		const holder = lease.holder === null ? '' : ` (held by ${lease.holder.runId})`;
		const reason = lease.reason === undefined ? '' : `: ${lease.reason}`;
		throw new RecordRefusal(`the project's checkout is in use${holder}${reason}`);
	}
	try {
		return await work();
	} finally {
		await lease.release();
	}
}

/** Under the lease: check again, archive, stage, then publish and verify, all or none. */
async function applyUnderLease(
	snapshot: ProjectSnapshot,
	plan: RecordPlan,
	options: ExecuteOptions,
): Promise<void> {
	await requireNoActiveRun(snapshot.projectDir);
	requireExpectations(plan.changes, options.expect);
	await requireUnchangedOnDisk(snapshot.metadataDir, plan.changes);
	await requireSnapshotCurrent(snapshot);
	await archiveAndStage(snapshot, plan, options);
	await publishChanges(
		snapshot.metadataDir,
		options.archive,
		plan.changes,
		options.io ?? nodePublishIo,
	);
}

/**
 * Check a plan and, with `apply`, carry it out. The whole after-state is validated, and the layout
 * of every file proven, before anything is written. Then, under the checkout lease, it refuses
 * during a run or when any file differs from what the caller read, archives every touched file,
 * stages the new contents, checks once more, and publishes all or none.
 */
export async function executePlan(
	snapshot: ProjectSnapshot,
	plan: RecordPlan,
	options: ExecuteOptions,
): Promise<ExecuteResult> {
	const validation = await validatePlan(snapshot, plan.changes);
	requireValid(validation);
	if (!options.apply) return { applied: false, validation };
	await withCheckoutLease(snapshot.projectDir, () => applyUnderLease(snapshot, plan, options));
	return { applied: true, validation };
}
