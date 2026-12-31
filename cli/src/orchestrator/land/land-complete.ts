// The step after a landing: every record the hold parked for review is completed, as `aidd records
// close` would do it with the landed commit. It is a step of its own, because the work is in the
// project by then whatever becomes of its records. One already completed is left alone, so running
// it again finishes what an earlier try left.

import type { LandReport } from 'aidd-shared/runs/land-report';

import { heldForReview } from 'aidd-shared/metadata/features';
import { executePlan } from 'aidd-shared/metadata/records/execute';
import { planClose } from 'aidd-shared/metadata/records/plan-change';
import {
	type ProjectSnapshot,
	readProjectSnapshot,
	sha256OrAbsent,
} from 'aidd-shared/metadata/records/snapshot';
import { archiveFolder } from 'aidd-shared/metadata/records/staging';

import { refuse } from './land-lease.ts';
import { landingOf } from './land-preconditions.ts';

export interface CompleteInput {
	expectHead: string;
	projectDir: string;
	runId: string;
}

interface ParkedRecord {
	id: string;
	shippedVersion?: string | undefined;
	shipsNothing?: string | undefined;
}

function nextParked({ records }: ProjectSnapshot, runId: string): ParkedRecord | undefined {
	for (const [id, { value }] of records) {
		const held = heldForReview(value ?? {})?.held;
		if (held?.runId !== runId) continue;
		const { shippedVersion, shipsNothing } = held;
		return { id, shippedVersion, shipsNothing };
	}
	return undefined;
}

async function closeRecord(
	snapshot: ProjectSnapshot,
	commit: string,
	{ id, shippedVersion, shipsNothing }: ParkedRecord,
): Promise<void> {
	const now = new Date();
	const plan = planClose(
		snapshot,
		{
			commit,
			feature: id,
			note: 'Landed after a review of the held work.',
			...(shippedVersion === undefined ? {} : { shippedVersion }),
			...(shipsNothing === undefined ? {} : { shipsNothing }),
		},
		now,
	);
	const expect = new Map(plan.changes.map(({ before, path }) => [path, sha256OrAbsent(before)]));
	const archive = await archiveFolder(snapshot.metadataDir, 'close', id, now);
	await executePlan(snapshot, plan, { apply: true, archive, expect });
}

// Each record is chosen from the very bytes its close is checked against, so one that was reopened
// or parked by another run in between is never completed for this hold.
async function completeParked(input: CompleteInput): Promise<LandReport> {
	const { expectHead, projectDir, runId } = input;
	const lines: string[] = [];
	for (;;) {
		const snapshot = await readProjectSnapshot(projectDir);
		const record = nextParked(snapshot, runId);
		if (record === undefined) return { lines, ok: true };
		try {
			await closeRecord(snapshot, expectHead, record);
			lines.push(`completed ${record.id}`);
		} catch (err) {
			const reason = err instanceof Error ? err.message : String(err);
			return refuse(...lines, `${record.id} is still open: ${reason}`);
		}
	}
}

/** Complete the records of a landed hold. */
export async function completeLanded(input: CompleteInput): Promise<LandReport> {
	const { expectHead, projectDir, runId } = input;
	const landing = await landingOf(projectDir, runId);
	if (landing === undefined)
		return refuse(`held run ${runId} has not landed, so its records stay as they are`);
	if (landing.head !== expectHead)
		return refuse(`--head ${expectHead} is not the head that landed, ${landing.head}`);
	const report = await completeParked(input);
	return report.lines.length === 0
		? { ...report, lines: [`no record of held run ${runId} is open`] }
		: report;
}
