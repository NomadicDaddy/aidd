// Finishing a coding run's worktree: joined to a hold, held, merged back or discarded.

import type { AiddStore } from 'aidd-shared/metadata/store';
import type { WorktreePlan } from 'aidd-shared/plan/types';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import type { MergeConflictResolver } from './merge-resolver.ts';
import type { MergeCheck } from './staged-reference-landing.ts';
import type { WorktreeFinalization } from './worktree-evidence.ts';
import type { WorktreeMetadataSession } from './worktree-metadata-session.ts';

import { type RetakeCheckout, retakeCheckoutFor } from '../../checkout-lease.ts';
import { finalizeJoinedHold } from './joined-hold.ts';
import { withKeptPointers } from './kept-pointers.ts';
import { finalizeRunWorktree, keepsHeldWork } from './worktree-evidence.ts';
import { finalizeHeldWorktree } from './worktree-hold.ts';

/** An audit keeps the project's checkout lease for its whole run; a coding run gave it up after
 * setup and takes it again for its canonical writes, merge-back included. */
export async function finalizeCodingWorktree(input: {
	asks: boolean | undefined;
	exitCode: number;
	guarded: readonly string[];
	mergeCheck: MergeCheck | undefined;
	projectDir: string;
	records: readonly string[];
	resolveConflict: MergeConflictResolver;
	retakeCheckout: RetakeCheckout | undefined;
	session: WorktreeMetadataSession;
	store: AiddStore;
	worktree: WorktreePlan;
}): Promise<WorktreeFinalization> {
	const { guarded, retakeCheckout, store, ...finalization } = input;
	const lease = await retakeCheckoutFor(retakeCheckout, input.worktree.dir);
	if (!lease.held) {
		return {
			checkoutUnheld: true,
			evidenceFiles: 0,
			mergeStatus: 'withheld',
			overrideExitCode: orchestratorExitCodes.mergeConflictParked,
		};
	}
	try {
		const { joined } = input.worktree;
		if (joined) return await finalizeJoinedHold({ ...finalization, guarded }, joined);
		// A requested hold never reaches merge-back; a run that kept no work is discarded as ever.
		if (input.worktree.hold && keepsHeldWork(input))
			return await finalizeHeldWorktree({ ...finalization, guarded });
		// Still under the lease: point the run's open records at any work its teardown kept.
		return await withKeptPointers(
			store,
			input.projectDir,
			await finalizeRunWorktree(finalization),
		);
	} finally {
		await lease.release?.();
	}
}
