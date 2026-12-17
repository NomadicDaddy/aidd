import { acquireCheckoutLease } from '../checkout-leases.ts';
import { MetadataWriteBusyError, withMetadataWriteClaim } from '../metadata-write-claim.ts';
import { requireExpectations, requireNoActiveRun, requireUnchangedOnDisk } from './guards.ts';
import {
	isConsolidationOperation,
	requireOnlyCallingRun,
	withRecordsApplyClaim,
} from './in-run.ts';
import { nodePublishIo, publishChanges, type PublishIo, type RestoreIo } from './publish.ts';
import { type IdentityProbe, provenCallingRun } from './run-identity.ts';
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
	/** The `--at` time the operation was pinned to; an in-run notes trim must be, and stamped so. */
	at?: Date;
	/** Called after staging and before publishing; a test seam for a run appearing late. */
	beforePublish?: () => Promise<void>;
	/**
	 * How to prove a run calling from inside itself. Without it, or without a proven
	 * consolidation run, the apply refuses during any run, as it always has.
	 */
	caller?: IdentityProbe;
	/** The sha256 (or `absent`) the caller read for each file, by `.aidd`-relative path. */
	expect: Map<string, string>;
	io?: { restore?: RestoreIo; writeStage?: StageWrite } & PublishIo;
}

/** The run check made before the first write and again before publish. */
type RunGuard = () => Promise<void>;

export interface ExecuteResult {
	applied: boolean;
	validation: PlanValidation;
}

/**
 * Everything that must hold before a byte is written, rechecked once more just before publish: no
 * run, the planned files as read, and every other input validation used (all records, the roadmap
 * and the ledger) unchanged since the plan was validated.
 */
async function preconditions(
	snapshot: ProjectSnapshot,
	plan: RecordPlan,
	runGuard: RunGuard,
): Promise<void> {
	await runGuard();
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
	runGuard: RunGuard,
): Promise<void> {
	const created = nothingCreated();
	try {
		await createArchive(snapshot.metadataDir, options.archive, created);
		await writeArchive(snapshot.metadataDir, options.archive, plan);
		await stageChanges(snapshot.metadataDir, plan.changes, created, options.io?.writeStage);
		await options.beforePublish?.();
		await preconditions(snapshot, plan, runGuard);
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

/** Hold the claim a panel edit and a finishing run also write under, for the checks and the writes
 * together. The lease doesn't keep out a panel edit. */
async function withWriteClaim(projectDir: string, work: () => Promise<void>): Promise<void> {
	try {
		await withMetadataWriteClaim(projectDir, work);
	} catch (err) {
		if (err instanceof MetadataWriteBusyError) throw new RecordRefusal(err.message);
		throw err;
	}
}

/** Under the lease: check again, archive, stage, then publish and verify, all or none. */
async function applyUnderLease(
	snapshot: ProjectSnapshot,
	plan: RecordPlan,
	options: ExecuteOptions,
	runGuard: RunGuard,
): Promise<void> {
	await runGuard();
	requireExpectations(plan.changes, options.expect);
	await requireUnchangedOnDisk(snapshot.metadataDir, plan.changes);
	await requireSnapshotCurrent(snapshot);
	await archiveAndStage(snapshot, plan, options, runGuard);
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
 * stages the new contents, checks once more, and publishes all or none. A consolidation run's own
 * fold or notes trim, proven by `options.caller`, takes the in-run apply claim instead of the lease
 * (which its run holds), and is checked against that run in place of the no-run check.
 */
export async function executePlan(
	snapshot: ProjectSnapshot,
	plan: RecordPlan,
	options: ExecuteOptions,
): Promise<ExecuteResult> {
	const validation = await validatePlan(snapshot, plan.changes);
	requireValid(validation);
	if (!options.apply) return { applied: false, validation };
	const apply = (guard: RunGuard) => (): Promise<void> =>
		withWriteClaim(snapshot.projectDir, () => applyUnderLease(snapshot, plan, options, guard));
	const { caller } = options;
	const run =
		caller !== undefined && isConsolidationOperation(plan, options.at)
			? await provenCallingRun(snapshot.projectDir, caller)
			: null;
	if (caller === undefined || run === null) {
		const noRun = (): Promise<void> => requireNoActiveRun(snapshot.projectDir);
		await withCheckoutLease(snapshot.projectDir, apply(noRun));
	} else {
		const onlyRun = (): Promise<void> =>
			requireOnlyCallingRun(snapshot.projectDir, run, caller);
		await withRecordsApplyClaim(snapshot.projectDir, apply(onlyRun));
	}
	return { applied: true, validation };
}
