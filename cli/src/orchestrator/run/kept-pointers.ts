// The record side of kept work: each record a run selected and did not complete gets
// `blockingContext.kept` naming the ref its teardown kept. Called while the run still holds the
// project's checkout lease (finalizeCodingWorktree), after teardown. The pointer is a convenience,
// not the only way to find the work: the ref and its trailers are (kept-work.ts).

import type { Feature, GateBlockingContext } from 'aidd-shared/metadata/features';
import type { AiddStore } from 'aidd-shared/metadata/store';

import type { KeptWork } from './kept-work.ts';
import type { WorktreeFinalization } from './worktree-evidence.ts';

/** A finalization with its kept work pointed at from the run's open records; any pointer that
 * could not be written is named on it for the ledger line. */
export async function withKeptPointers(
	store: AiddStore,
	finalized: WorktreeFinalization,
): Promise<WorktreeFinalization> {
	const kept = finalized.teardown?.kept;
	if (kept === undefined) return finalized;
	const unwritten = await writeKeptPointers(store, kept);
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
					reason: `the run ended with uncommitted work, kept on ${kept.ref}`,
				}
			: { ...context, kept: pointer };
	return { ...feature, blockingContext };
}

/**
 * Write the kept pointer onto each of `kept.records` that is still open. A record that changed
 * between the read and the write, is gone, or can't carry the pointer is left as it is, and its id
 * returned so the ledger line names it instead. Status is never changed.
 * @returns The ids whose pointer was not written.
 */
export async function writeKeptPointers(store: AiddStore, kept: KeptWork): Promise<string[]> {
	const unwritten: string[] = [];
	const parkedAt = new Date().toISOString();
	for (const id of kept.records) {
		if ((await writePointer(store, id, kept, parkedAt)) === 'unwritten') unwritten.push(id);
	}
	return unwritten;
}

/** One record's pointer: `skipped` for a completed record, which needs none. */
async function writePointer(
	store: AiddStore,
	id: string,
	kept: KeptWork,
	parkedAt: string,
): Promise<'skipped' | 'unwritten' | 'written'> {
	const before = await store.readFeature(id).catch(() => undefined);
	if (before?.status === 'completed') return 'skipped';
	const next = before && withPointer(before, kept, parkedAt);
	if (next === undefined) return 'unwritten';
	// Compare again just before the write: an edit made since the read wins, and this pointer
	// falls back to the ledger line.
	const now = await store.readFeature(id).catch(() => undefined);
	if (JSON.stringify(now) !== JSON.stringify(before)) return 'unwritten';
	return store.writeFeature(next).then(
		() => 'written',
		() => 'unwritten',
	);
}
