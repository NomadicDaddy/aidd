// A worktree run's effective outcome, for the ledger line and the final observer alike: finalization
// runs here, after the run-end git accounting and before the ledger append and terminal heartbeat,
// so both record what really happened to the run's work (merged, parked, held or discarded) and
// never the pre-merge success. A held run's pin rides the ledger's `worktree` entry, which the
// reaper and `aidd land` read.

import type { StopReason } from 'aidd-shared/orchestrator/result';
import type { RunPlan } from 'aidd-shared/plan/types';

import type { OrchestratorDeps, RunAccumulator } from './types.ts';
import type { WorktreeFinalization } from './worktree-evidence.ts';

import { consolidationViolated } from './consolidation-guard.ts';
import { finalizationOutcome } from './finalization-outcome.ts';
import { keptSentence } from './kept-work-text.ts';
import { stagedReferenceMergeCheck, stagedReferenceViolated } from './staged-reference-guard.ts';
import { keptMetadataSentence } from './worktree-metadata-keep.ts';

export interface WorktreeOutcome {
	checkoutUnheld: boolean;
	exitCode: number;
	/** Fields the run's ledger line carries about its worktree. */
	ledgerFields: Record<string, unknown>;
	/** Where a discarded run's `.aidd` edits are. The AI summary is written before finalization,
	 * so the run's end adds this to it as well as to `summary`, for the finish notice. */
	metadataNote?: string;
	stopReason: StopReason;
	summary: string;
	/** The worktree's merge status, for the final observer; undefined for a run without one. */
	worktreeMergeStatus: string | undefined;
}

/** The ledger's `worktree` entry: how the run's worktree resolved, and a held run's whole pin. */
function worktreeEntry(plan: RunPlan, finalization: WorktreeFinalization): Record<string, unknown> {
	return {
		branch: plan.worktree?.branch,
		dir: plan.worktree?.dir,
		mergeStatus: finalization.mergeStatus,
		...(finalization.held ?? {}),
		...(finalization.withheldReason === undefined
			? {}
			: { withheldReason: finalization.withheldReason }),
		...teardownFields(finalization),
	};
}

/** Whether teardown removed the checkout, why not, and the work it kept with its files. */
function teardownFields(finalization: WorktreeFinalization): Record<string, unknown> {
	const { keptPointerUnwritten, teardown } = finalization;
	if (teardown === undefined) return {};
	const kept = teardown.kept;
	return {
		removed: teardown.kind === 'removed',
		...('reason' in teardown ? { reason: teardown.reason, removalOutcome: teardown.kind } : {}),
		...(kept === undefined
			? {}
			: {
					kept: {
						commit: kept.commit,
						files: kept.files,
						index: kept.index,
						parent: kept.parent,
						ref: kept.ref,
					},
				}),
		...(keptPointerUnwritten === undefined ? {} : { keptPointerUnwritten }),
	};
}

/** Where a discarded run's `.aidd` edits are: copied beside its evidence, or still in its kept
 * worktree when the copy failed. Undefined when the run left none. */
function metadataSentence(finalization: WorktreeFinalization): string | undefined {
	const { keptMetadata, metadataKeepFailed } = finalization;
	if (keptMetadata !== undefined) return keptMetadataSentence(keptMetadata);
	if (metadataKeepFailed === undefined) return undefined;
	return `Its .aidd edits could not be copied (${metadataKeepFailed.reason}), so its worktree was kept at ${metadataKeepFailed.dir}.`;
}

/** What the run's end message adds about its worktree: where its `.aidd` edits are, and any work
 * or checkout teardown kept. */
function teardownSentence(finalization: WorktreeFinalization): string | undefined {
	const teardown = finalization.teardown;
	const metadata = metadataSentence(finalization);
	const sentences = [
		...(metadata === undefined ? [] : [metadata]),
		...(teardown?.kept === undefined ? [] : [`Teardown ${keptSentence(teardown.kept)}.`]),
		...(teardown !== undefined && 'reason' in teardown
			? [
					`Its worktree was ${teardown.kind === 'partial' ? 'partly removed' : 'kept'}: ${teardown.reason}.`,
				]
			: []),
	];
	return sentences.length === 0 ? undefined : sentences.join(' ');
}

// What the run's ledger line records about its worktree: any refused landing, and the worktree
// entry the reaper and aidd land read.
function ledgerFieldsOf(
	plan: RunPlan,
	finalization: WorktreeFinalization,
): Record<string, unknown> {
	const refused = finalization.landingRefusal?.refused;
	return {
		...(refused === undefined ? {} : { stagedReferenceLandingRefusal: refused }),
		...(plan.worktree === undefined ? {} : { worktree: worktreeEntry(plan, finalization) }),
	};
}

// A guard that refused the run's change outranks its question: nothing of it may be published.
function stoppedToAsk(acc: RunAccumulator, stopReason: StopReason): boolean {
	return (
		stopReason === 'blocked_needs_user_input' &&
		!consolidationViolated(acc) &&
		!stagedReferenceViolated(acc)
	);
}

export async function settleWorktreeOutcome(
	plan: RunPlan,
	acc: RunAccumulator,
	deps: OrchestratorDeps,
	run: { exitCode: number; stopReason: StopReason; summary: string },
): Promise<WorktreeOutcome> {
	const unchanged = { checkoutUnheld: false, ledgerFields: {}, worktreeMergeStatus: undefined };
	if (!deps.finalizeWorktree) return { ...run, ...unchanged };
	const mergeCheck = stagedReferenceMergeCheck(acc, deps);
	const guarded = deps.stagedReferences?.guarded ?? [];
	const records = [...acc.selectedFeatures];
	const finalization = await deps.finalizeWorktree(
		run.exitCode,
		mergeCheck,
		guarded,
		records,
		stoppedToAsk(acc, run.stopReason),
	);
	const keptSentenceText = teardownSentence(finalization);
	const told =
		keptSentenceText === undefined
			? run
			: { ...run, summary: `${run.summary} ${keptSentenceText}` };
	const metadataNote = metadataSentence(finalization);
	const settled = {
		checkoutUnheld: finalization.checkoutUnheld === true,
		ledgerFields: ledgerFieldsOf(plan, finalization),
		...(metadataNote === undefined ? {} : { metadataNote }),
		worktreeMergeStatus: finalization.mergeStatus,
	};
	const exitCode = finalization.overrideExitCode;
	if (exitCode === undefined) return { ...told, ...settled };
	const outcome = finalizationOutcome(told.summary, finalization, exitCode, plan.projectDir);
	return { ...settled, exitCode, ...outcome };
}
