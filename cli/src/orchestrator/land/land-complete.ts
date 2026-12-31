// The step after a landing: every record the hold parked for review is completed, as `aidd records
// close` would do it with the landed commit. It is a step of its own, because the work is in the
// project by then whatever becomes of its records. One already completed is left alone, so running
// it again finishes what an earlier try left.

import type { LandReport } from 'aidd-shared/runs/land-report';

import { type Feature, heldForReview } from 'aidd-shared/metadata/features';
import { executePlan } from 'aidd-shared/metadata/records/execute';
import { planClose } from 'aidd-shared/metadata/records/plan-change';
import { readProjectSnapshot, sha256OrAbsent } from 'aidd-shared/metadata/records/snapshot';
import { archiveFolder } from 'aidd-shared/metadata/records/staging';
import { FileAiddStore } from 'aidd-shared/metadata/store';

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

function parkedBy(runId: string): (feature: Feature) => ParkedRecord[] {
	return (feature) => {
		const held = heldForReview(feature)?.held;
		if (held?.runId !== runId) return [];
		const { shippedVersion, shipsNothing } = held;
		return [{ id: feature.directory ?? feature.id, shippedVersion, shipsNothing }];
	};
}

async function closeRecord(
	projectDir: string,
	commit: string,
	{ id, shippedVersion, shipsNothing }: ParkedRecord,
): Promise<void> {
	const now = new Date();
	const snapshot = await readProjectSnapshot(projectDir);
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

/** Complete the records of a landed hold. */
export async function completeLanded(input: CompleteInput): Promise<LandReport> {
	const { expectHead, projectDir, runId } = input;
	const landing = await landingOf(projectDir, runId);
	if (landing === undefined)
		return refuse(`held run ${runId} has not landed, so its records stay as they are`);
	if (landing.head !== expectHead)
		return refuse(`--head ${expectHead} is not the head that landed, ${landing.head}`);
	const features = await new FileAiddStore(projectDir).listFeatures({ includeAudit: true });
	const parked = features.flatMap(parkedBy(runId));
	const lines: string[] = [];
	for (const record of parked) {
		try {
			await closeRecord(projectDir, landing.head, record);
			lines.push(`completed ${record.id}`);
		} catch (err) {
			const reason = err instanceof Error ? err.message : String(err);
			return refuse(...lines, `${record.id} is still open: ${reason}`);
		}
	}
	return {
		lines: lines.length === 0 ? [`no record of held run ${runId} is open`] : lines,
		ok: true,
	};
}
