import type { StopReason } from 'aidd-shared/orchestrator/result';
import type { RunPlan } from 'aidd-shared/plan/types';

import type { GitCommitSummary, OrchestratorDeps, RunAccumulator } from './types.ts';

import { settleConsolidationOutcome } from './consolidation-guard-outcome.ts';
import { checkConsolidation, consolidationViolated } from './consolidation-guard.ts';
import {
	checkStagedReferences,
	settleStagedReferenceOutcome,
	stagedReferenceViolated,
} from './staged-reference-guard.ts';

// The run guards that stop a run and refuse its work: the consolidation guard (an open finding
// lost) and the staged-reference guard (a staged skill reference committed). Each check point runs
// both, so a stop from either blocks awards, auto-commits and the worktree merge alike.

/** Run both guards' checks, and say whether either has stopped the run. */
export async function checkRunGuards(
	acc: RunAccumulator,
	plan: RunPlan,
	deps: Pick<OrchestratorDeps, 'stagedReferences' | 'store'>,
	commits?: readonly GitCommitSummary[],
): Promise<boolean> {
	await checkConsolidation(acc, plan, deps.store);
	await checkStagedReferences(acc, plan, deps, commits);
	return runGuardStopped(acc);
}

export function runGuardStopped(acc: RunAccumulator): boolean {
	return consolidationViolated(acc) || stagedReferenceViolated(acc);
}

/** The run's final code and stop reason once both guards have had their say. */
export function settleRunGuardOutcomes(
	acc: RunAccumulator,
	exitCode: number,
	stopReason: StopReason,
): { exitCode: number; stopReason: StopReason } {
	const consolidated = settleConsolidationOutcome(acc, exitCode, stopReason);
	return settleStagedReferenceOutcome(acc, consolidated.exitCode, consolidated.stopReason);
}
