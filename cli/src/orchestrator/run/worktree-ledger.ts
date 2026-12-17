// A worktree run's effective outcome, for the ledger line and the final observer alike: finalization
// runs here, after the run-end git accounting and before the ledger append and terminal heartbeat,
// so both record what really happened to the run's work (merged, parked, held or discarded) and
// never the pre-merge success. A held run's pin rides the ledger's `worktree` entry, which the
// reaper and `aidd land` read.

import type { StopReason } from 'aidd-shared/orchestrator/result';
import type { RunPlan } from 'aidd-shared/plan/types';

import type { OrchestratorDeps, RunAccumulator } from './types.ts';
import type { WorktreeFinalization } from './worktree-evidence.ts';

import { finalizationOutcome } from './finalization-outcome.ts';
import { stagedReferenceMergeCheck } from './staged-reference-guard.ts';

export interface WorktreeOutcome {
	checkoutUnheld: boolean;
	exitCode: number;
	/** Fields the run's ledger line carries about its worktree. */
	ledgerFields: Record<string, unknown>;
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
	};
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
	const finalization = await deps.finalizeWorktree(run.exitCode, mergeCheck, guarded);
	const settled = {
		checkoutUnheld: finalization.checkoutUnheld === true,
		ledgerFields: ledgerFieldsOf(plan, finalization),
		worktreeMergeStatus: finalization.mergeStatus,
	};
	const exitCode = finalization.overrideExitCode;
	if (exitCode === undefined) return { ...run, ...settled };
	const outcome = finalizationOutcome(run.summary, finalization, exitCode, plan.projectDir);
	return { ...settled, exitCode, ...outcome };
}
