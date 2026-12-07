import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { acquireCheckoutLease } from '../checkout-leases.ts';
import { requireExpectations, requireNoActiveRun, requireUnchangedOnDisk } from './guards.ts';
import {
	nodePublishIo,
	publishChanges,
	type PublishIo,
	removeStages,
	type RestoreIo,
	stageChanges,
	writeArchive,
} from './publish.ts';
import { type ProjectSnapshot, readOptional, sha256OrAbsent } from './snapshot.ts';
import { type RecordPlan, RecordRefusal } from './types.ts';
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
	io?: { restore?: RestoreIo } & PublishIo;
}

export interface ExecuteResult {
	applied: boolean;
	validation: PlanValidation;
}

/** Remove what this operation wrote before it published anything: stages and its archive. */
async function abandon(
	snapshot: ProjectSnapshot,
	plan: RecordPlan,
	archive: string,
): Promise<void> {
	await removeStages(snapshot.metadataDir, plan.changes);
	await rm(join(snapshot.metadataDir, archive), { force: true, recursive: true });
}

/** Everything that must hold before a byte is written, rechecked once more just before publish. */
async function preconditions(snapshot: ProjectSnapshot, plan: RecordPlan): Promise<void> {
	await requireNoActiveRun(snapshot.projectDir);
	await requireUnchangedOnDisk(snapshot.metadataDir, plan.changes);
}

async function archiveAndStage(
	snapshot: ProjectSnapshot,
	plan: RecordPlan,
	options: ExecuteOptions,
): Promise<void> {
	try {
		await writeArchive(snapshot.metadataDir, options.archive, plan);
		await stageChanges(snapshot.metadataDir, plan.changes);
		await options.beforePublish?.();
		await preconditions(snapshot, plan);
	} catch (error) {
		await abandon(snapshot, plan, options.archive);
		throw error;
	}
}

/** Confirm every published file holds exactly the planned bytes. */
async function verifyPublished(snapshot: ProjectSnapshot, plan: RecordPlan): Promise<void> {
	for (const change of plan.changes) {
		const bytes = await readOptional(join(snapshot.metadataDir, change.path));
		if (sha256OrAbsent(bytes) !== sha256OrAbsent(change.after)) {
			throw new Error(`${change.path} does not hold the planned content after publishing`);
		}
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

/** Under the lease: check again, archive, stage, publish all or none, and verify. */
async function applyUnderLease(
	snapshot: ProjectSnapshot,
	plan: RecordPlan,
	options: ExecuteOptions,
): Promise<void> {
	await requireNoActiveRun(snapshot.projectDir);
	requireExpectations(plan.changes, options.expect);
	await requireUnchangedOnDisk(snapshot.metadataDir, plan.changes);
	await archiveAndStage(snapshot, plan, options);
	await publishChanges(
		snapshot.metadataDir,
		options.archive,
		plan.changes,
		options.io ?? nodePublishIo,
	);
	await verifyPublished(snapshot, plan);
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
