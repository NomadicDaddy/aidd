// The record side of kept work: each record a run selected and did not complete gets
// `blockingContext.kept` naming the ref its teardown kept. Called while the run still holds the
// project's checkout lease (finalizeCodingWorktree), after teardown. The pointer is a convenience,
// not the only way to find the work: the ref and its trailers are (kept-work.ts).

import type { Feature, GateBlockingContext } from 'aidd-shared/metadata/features';
import type { AiddStore } from 'aidd-shared/metadata/store';

import { withMetadataWriteClaim } from 'aidd-shared/metadata/metadata-write-claim';

import type { KeptWork } from './kept-work.ts';
import type { WorktreeFinalization } from './worktree-evidence.ts';

import { keptKindOf } from './kept-work-text.ts';

/** A finalization with its kept work pointed at from the run's open records; any pointer that
 * could not be written is named on it for the ledger line. */
export async function withKeptPointers(
	store: AiddStore,
	projectDir: string,
	finalized: WorktreeFinalization,
): Promise<WorktreeFinalization> {
	const kept = finalized.teardown?.kept;
	if (kept === undefined) return finalized;
	const unwritten = await writeKeptPointers(store, projectDir, kept);
	return unwritten.length === 0 ? finalized : { ...finalized, keptPointerUnwritten: unwritten };
}

/** The record with its pointer, or undefined when it can't carry one: a held park belongs to
 * `aidd land`, and a record waiting for approval without a context must not start reading as
 * parked. */
function withPointer(feature: Feature, kept: KeptWork, parkedAt: string): Feature | undefined {
	const { commit, parent, ref, runId } = kept;
	const pointer = { commit, parent, ref, runId };
	const context = feature.blockingContext;
	if (context !== undefined && !('commands' in context)) return undefined;
	if (context === undefined && feature.status === 'waiting_approval') return undefined;
	const blockingContext: GateBlockingContext =
		context === undefined
			? {
					commands: [],
					kept: pointer,
					outputExcerpt: '',
					parkedAt,
					reason: keptReason(kept),
				}
			: { ...context, kept: pointer };
	return { ...feature, blockingContext };
}

function keptReason(kept: KeptWork): string {
	const what =
		keptKindOf(kept) === 'commits'
			? 'commits the branch it started from did not hold'
			: 'uncommitted work';
	return `the run ended with ${what}, kept on ${kept.ref}`;
}

/**
 * Write the kept pointer onto each of `kept.records` that is still open. Each record's read and
 * write happen under the project's metadata write claim, the one the panel, `aidd records` and a
 * run's write-back take, so no claiming writer's edit lands between them. A record that is gone,
 * can't carry the pointer, or whose claim stayed busy past the wait is left as it is, and its id
 * returned so the ledger line names it instead. Status is never changed.
 * @param waitMs - How long to wait for another writer's claim; tests shorten it.
 * @returns The ids whose pointer was not written.
 */
export async function writeKeptPointers(
	store: AiddStore,
	projectDir: string,
	kept: KeptWork,
	waitMs?: number,
): Promise<string[]> {
	const unwritten: string[] = [];
	const parkedAt = new Date().toISOString();
	for (const id of kept.records) {
		const outcome = await withMetadataWriteClaim(
			projectDir,
			() => writePointer(store, id, kept, parkedAt),
			waitMs,
		).catch(() => 'unwritten' as const);
		if (outcome === 'unwritten') unwritten.push(id);
	}
	return unwritten;
}

/** One record's pointer, read and written inside the claim: `skipped` for a completed record,
 * which needs none. */
async function writePointer(
	store: AiddStore,
	id: string,
	kept: KeptWork,
	parkedAt: string,
): Promise<'skipped' | 'unwritten' | 'written'> {
	const record = await store.readFeature(id).catch(() => undefined);
	if (record?.status === 'completed') return 'skipped';
	const next = record && withPointer(record, kept, parkedAt);
	if (next === undefined) return 'unwritten';
	await store.writeFeature(next);
	return 'written';
}
