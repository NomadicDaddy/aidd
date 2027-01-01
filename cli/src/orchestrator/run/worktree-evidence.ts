// Run-evidence persistence + worktree finalization. A worktree run writes its iteration logs
// and ledger into the throwaway checkout's `.aidd`, which is gitignored — nothing rides the
// merge back, and the worktree is removed on success AND failure. Without this module every
// worktree run silently destroyed its own evidence. Finalization therefore always copies the
// run's iteration files into the canonical `.aidd/iterations` FIRST (success, failure, no-work,
// and parked alike), then decides the worktree's fate, and only applies the run's metadata
// delta to the canonical store when the source merge landed (or was a no-op).

import type { WorktreePlan } from 'aidd-shared/plan/types';
import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import type { MergeConflictResolver } from './merge-resolver.ts';
import type { MergeCheck, RefusedLanding } from './staged-reference-landing.ts';
import type { WorktreeMetadataSession } from './worktree-metadata-session.ts';
import type { Teardown } from './worktree-teardown.ts';

import { persistRunEvidence } from './iteration-evidence.ts';
import { type MergeBackStatus, mergeRunBack } from './worktree-manager.ts';
import { keepRunMetadata, type KeptMetadata } from './worktree-metadata-keep.ts';
import {
	detectWorktreeMetadataConflicts,
	writeBackWorktreeMetadata,
} from './worktree-metadata-session.ts';
import { removeRunWorktree, runIdOf } from './worktree-removal.ts';

export interface WorktreeFinalization {
	/** Audit source changes are never merged; diff failures also fail closed. */
	auditIntegrity?: { error?: string; paths: string[] };
	/** Present when the run could not take the project's checkout lease back, so the merge was
	 * withheld and the rest of the run must not write to the project beyond its ledger line. */
	checkoutUnheld?: true;
	/** Iteration files copied into the canonical `.aidd/iterations`. */
	evidenceFiles: number;
	/** Present when copying evidence into the canonical `.aidd` FAILED: the worktree (holding
	 * the only copy of the run's iteration logs) is preserved instead of removed, whatever the
	 * merge outcome, so the logs can be recovered manually. */
	evidencePersistFailed?: true;
	/** Present on a held run: the immutable pin `aidd land` lands, recorded in the ledger. */
	held?: HeldRunPin;
	/** Present when a git hook refused the merge commit: what it printed. The worktree is preserved,
	 * metadata withheld and the run parks (exit 77) as for any blocked merge. */
	hookRefusal?: { branch: string; dir: string; message: string };
	/** A discarded run's `.aidd` delta, copied beside its evidence before teardown. */
	keptMetadata?: KeptMetadata;
	/** Records whose kept-work pointer could not be written; the ledger line names them instead. */
	keptPointerUnwritten?: string[];
	/** Present when merge-back refused commits that touch staged-reference paths: every one, with its
	 * origin. The worktree is preserved, metadata withheld and the run parks (exit 77) as for any
	 * blocked merge; this says why. */
	landingRefusal?: { branch: string; dir: string; refused: RefusedLanding[] };
	/** How the run branch resolved; 'discarded' = non-success run rolled back unmerged,
	 * 'withheld' = a run whose merge (or hold) was never completed, its worktree kept, because a
	 * metadata conflict or a hold precondition stopped it first; 'held' = kept for review. */
	mergeStatus: 'discarded' | 'held' | 'withheld' | MergeBackStatus;
	/** Metadata files applied to the canonical store (merged/noop runs only). */
	metadataApplied?: number;
	/** `.aidd` paths the run changed or deleted that ALSO changed canonically mid-run, forcing
	 * a park. Present only on a metadata-conflict park (canonical metadata left untouched). */
	metadataConflict?: string[];
	/** Present when copying a discarded run's `.aidd` delta failed: its worktree, the only copy,
	 * was kept instead of removed. */
	metadataKeepFailed?: { dir: string; reason: string };
	/** Present when the run must surface a non-success code (parked merge, exit 77). */
	overrideExitCode?: number;
	/** Present when teardown ran: whether the checkout went, and any uncommitted work it kept. */
	teardown?: Teardown;
	/** Why a requested hold kept the worktree without holding it (`mergeStatus: 'withheld'`). */
	withheldReason?: string;
}

/** Finalizes a worktree run from its exit code, the staged-reference guard's check and the run's
 * guarded paths (see OrchestratorDeps.finalizeWorktree). `asks` says that it stopped for a person. */
export type FinalizeWorktree = (
	exitCode: number,
	mergeCheck?: MergeCheck,
	guarded?: readonly string[],
	records?: readonly string[],
	asks?: boolean,
) => Promise<WorktreeFinalization>;

/** Decide a finished worktree run's fate:
 *
 * 1. Persist run evidence canonically — before any removal, for every outcome. If persistence
 *    itself fails, every branch below preserves the worktree instead of removing it.
 * 2. Non-success exit: discard the worktree (free rollback; canonical metadata untouched).
 * 3. Metadata conflict (checked BEFORE the merge): a `.aidd` file the run changed/deleted also
 *    changed canonically mid-run. Applying would silently clobber a concurrent edit, so the
 *    merge is never attempted, the whole delta is withheld, the worktree is preserved, and the
 *    run parks (exit 77) with the conflicting paths surfaced. Nothing — code or metadata —
 *    reaches the live tree, so the parked feature cannot end up merged-but-not-completed.
 * 4. Success: merge the source branch back; on merged/noop apply the metadata delta to the
 *    canonical store, then remove the worktree. (Write-back re-checks for conflicts as a
 *    last-resort guard against edits racing in after step 3; that late park leaves the merged
 *    code in place but never clobbers canonical metadata.)
 * 5. Blocked/conflicted merge: preserve the worktree AND withhold the metadata delta — nothing
 *    reached the live tree, so canonical metadata must not claim otherwise — and surface
 *    `mergeConflictParked` (77) for the ledger/heartbeat.
 */
// Which run outcomes keep what the run built. Success obviously; flailing too — the guard stops a
// run whose LAST iterations went in circles, and earlier ones may have landed real commits. Those
// are merged back and the feature parks as blocked (flailing) for a human, exactly as when flailing
// reported exit 0. Every other non-zero code means the run failed and its checkout is discarded.
export function keepsRunWork(exitCode: number): boolean {
	return (
		exitCode === orchestratorExitCodes.success || exitCode === orchestratorExitCodes.flailing
	);
}

/** Whether a hold takes in what the run built. A run that stopped to ask fails, but a person's answer
 * goes on from what it committed, so that stays in the hold as well. */
export function keepsHeldWork({
	asks,
	exitCode,
}: {
	asks?: boolean | undefined;
	exitCode: number;
}): boolean {
	return asks === true || keepsRunWork(exitCode);
}

/** Copy a discarded run's `.aidd` delta beside its evidence. A failure is returned, not thrown:
 * the worktree then holds the only copy, so the caller keeps it. */
export async function keepDiscardedMetadata(
	projectDir: string,
	worktree: WorktreePlan,
	session: WorktreeMetadataSession,
): Promise<Pick<WorktreeFinalization, 'keptMetadata' | 'metadataKeepFailed'>> {
	try {
		const kept = await keepRunMetadata(projectDir, worktree.dir, session, runIdOf(worktree));
		return kept === undefined ? {} : { keptMetadata: kept };
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		console.warn(
			`[worktree] keeping the run's .aidd edits FAILED (${reason}); preserving worktree ${worktree.dir} so they are not deleted.`,
		);
		return { metadataKeepFailed: { dir: worktree.dir, reason } };
	}
}

/** What happened to the worktree, from teardown's own result: no teardown means evidence could
 * not be persisted, so it was preserved without trying. */
function worktreeFate(removal: { teardown?: Teardown }, removedWord: string): string {
	switch (removal.teardown?.kind) {
		case 'kept':
			return 'kept';
		case 'partial':
			return 'partly removed';
		case 'removed':
			return removedWord;
		case undefined:
			return 'preserved (evidence unrecovered)';
	}
}

export async function finalizeRunWorktree(input: {
	exitCode: number;
	/** The staged-reference merge check: the checked tip merge-back takes, and the guarded paths. */
	mergeCheck?: MergeCheck | undefined;
	projectDir: string;
	/** The records the run selected, named in any kept work's trailers. */
	records?: readonly string[];
	resolveConflict?: MergeConflictResolver;
	session: WorktreeMetadataSession;
	worktree: WorktreePlan;
}): Promise<WorktreeFinalization> {
	const { exitCode, mergeCheck, projectDir, resolveConflict, session, worktree } = input;
	// Evidence persistence must never fail SILENTLY into worktree removal — the worktree holds
	// the only copy of the run's logs. On failure, every branch below preserves the checkout.
	let evidenceFiles = 0;
	let evidencePersisted = true;
	try {
		evidenceFiles = await persistRunEvidence(projectDir, worktree.dir);
	} catch (err) {
		evidencePersisted = false;
		console.warn(
			`[worktree] evidence persistence FAILED (${err instanceof Error ? err.message : String(err)}); ` +
				`preserving worktree ${worktree.dir} so the run's iteration logs are not destroyed — recover its .aidd/iterations manually.`,
		);
	}
	const removeOrPreserve = async (): Promise<{ teardown?: Teardown }> =>
		evidencePersisted
			? { teardown: await removeRunWorktree(projectDir, worktree, input.records) }
			: {};
	const evidenceFlag = evidencePersisted ? {} : ({ evidencePersistFailed: true } as const);
	if (!keepsRunWork(exitCode)) {
		// The run's .aidd edits are copied out before teardown; a failed copy keeps the worktree.
		const metadata = await keepDiscardedMetadata(projectDir, worktree, session);
		const uncopied = 'metadataKeepFailed' in metadata;
		const removal = uncopied ? {} : await removeOrPreserve();
		const fate = uncopied
			? 'preserved (.aidd edits uncopied)'
			: worktreeFate(removal, 'discarded');
		console.log(
			`[worktree] run failed (exit ${exitCode}); ${fate} worktree ${worktree.branch} (live tree untouched, ${evidenceFiles} evidence file(s) preserved).`,
		);
		return {
			...evidenceFlag,
			...metadata,
			...removal,
			evidenceFiles,
			mergeStatus: 'discarded',
		};
	}
	// Metadata-conflict check BEFORE the merge: a park must mean nothing reached the live tree.
	// Checking after mergeRunBack would land the run's code and THEN report a park — leaving the
	// feature's code merged while its canonical status stays stale, so the next selection cycle
	// could re-pick already-landed work.
	const conflicted = await detectWorktreeMetadataConflicts(projectDir, worktree.dir, session);
	if (conflicted.length > 0) {
		console.warn(
			`[worktree] metadata conflict — ${conflicted.length} .aidd file(s) changed ` +
				`canonically mid-run (run also changed them): ${conflicted.join(', ')}; ` +
				`merge not attempted, preserved worktree ${worktree.branch} at ${worktree.dir} ` +
				`for manual reconciliation (exit ${orchestratorExitCodes.mergeConflictParked}); ` +
				`live tree and canonical metadata left unchanged.`,
		);
		return {
			...evidenceFlag,
			evidenceFiles,
			mergeStatus: 'withheld',
			metadataConflict: conflicted,
			overrideExitCode: orchestratorExitCodes.mergeConflictParked,
		};
	}
	const merge = await mergeRunBack(projectDir, worktree, resolveConflict, mergeCheck);
	if (merge.status === 'merged' || merge.status === 'noop') {
		const result = await writeBackWorktreeMetadata(projectDir, worktree.dir, session);
		// Last-resort race guard: a canonical edit landed in the window between the pre-merge
		// conflict check and this write. The code merge already landed and stays, but canonical
		// metadata is never clobbered — the delta is withheld and the run parks with the paths
		// surfaced for manual reconciliation.
		if ('conflicted' in result) {
			console.warn(
				`[worktree] metadata conflict raced in after the merge — ${result.conflicted.length} ` +
					`.aidd file(s) changed canonically between the pre-merge check and write-back: ` +
					`${result.conflicted.join(', ')}; source merge kept, metadata delta withheld, ` +
					`preserved worktree ${worktree.branch} at ${worktree.dir} for manual reconciliation ` +
					`(exit ${orchestratorExitCodes.mergeConflictParked}); canonical metadata left unchanged.`,
			);
			return {
				...evidenceFlag,
				evidenceFiles,
				mergeStatus: merge.status,
				metadataConflict: result.conflicted,
				overrideExitCode: orchestratorExitCodes.mergeConflictParked,
			};
		}
		const removal = await removeOrPreserve();
		console.log(
			`[worktree] merge-back ${merge.status}; applied ${result.applied.length} metadata file(s) (${result.deleted.length} deleted), ${worktreeFate(removal, 'removed')} worktree ${worktree.branch}.`,
		);
		return {
			...evidenceFlag,
			...removal,
			evidenceFiles,
			mergeStatus: merge.status,
			metadataApplied: result.applied.length,
		};
	}
	console.warn(
		`[worktree] merge-back ${merge.status}; preserved branch ${worktree.branch} at ${worktree.dir} ` +
			`for manual resolution (exit ${orchestratorExitCodes.mergeConflictParked}); canonical metadata left unchanged.`,
	);
	return {
		...evidenceFlag,
		evidenceFiles,
		...(merge.hookMessage === undefined
			? {}
			: {
					hookRefusal: {
						branch: worktree.branch,
						dir: worktree.dir,
						message: merge.hookMessage,
					},
				}),
		...(merge.refused === undefined
			? {}
			: {
					landingRefusal: {
						branch: worktree.branch,
						dir: worktree.dir,
						refused: merge.refused,
					},
				}),
		mergeStatus: merge.status,
		overrideExitCode: orchestratorExitCodes.mergeConflictParked,
	};
}
