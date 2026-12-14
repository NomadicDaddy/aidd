import type { RunPlan } from 'aidd-shared/plan/types';

import type { MoveFn, OrchestratorDeps, RunAccumulator } from './types.ts';

import { writeRunSummary } from './artifacts.ts';
import { consolidationViolated } from './consolidation-guard.ts';

/** End the run once a violation is found, before any further dispatch or completion recovery. */
export async function endRunOnConsolidationViolation(input: {
	acc: RunAccumulator;
	deps: OrchestratorDeps;
	exitCode: number;
	move: MoveFn;
	plan: RunPlan;
	summary: string;
}): Promise<number | undefined> {
	const { acc, deps, exitCode, move, plan, summary } = input;
	if (!consolidationViolated(acc)) return undefined;
	move({ summary, type: 'complete' });
	return await writeRunSummary(deps, plan, acc, 'exit_error', exitCode, summary);
}
