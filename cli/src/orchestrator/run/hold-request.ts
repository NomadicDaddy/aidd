// What a run's arguments ask of a hold: whether it holds its branch, the pipeline session the hold
// stays open to, and the held run whose worktree it joins instead of making its own.

import type { RunPlan, WorktreePlan } from 'aidd-shared/plan/types';

import type { WorktreeMetadataSession } from './worktree-metadata-session.ts';

import { prepareJoinedRun } from './join-hold.ts';

export interface HoldRequest {
	/** `--hold`: the run keeps its commits on its branch for review, never merging. */
	hold?: boolean;
	/** `--hold-run`: the held run whose worktree this run joins. */
	holdRunId?: string | undefined;
	/** `--hold-session`: the pipeline session whose later steps may join the hold. */
	holdSession?: string | undefined;
}

const HOLDABLE_MODES: ReadonlySet<string> = new Set(['coding', 'directive', 'validate']);

/** Whether this run holds its branch for review; --hold on a run whose mode can't is refused. */
export function holdRequested(plan: RunPlan, hold: boolean | undefined): boolean {
	if (hold !== true) return false;
	if (!HOLDABLE_MODES.has(plan.mode)) {
		throw new Error(
			`--hold applies to a coding, validate or directive run; this is a ${plan.mode} run.`,
		);
	}
	return true;
}

/** A held run carries the request on its worktree plan, where finalization reads it. */
export function withHold(
	worktree: WorktreePlan,
	hold: boolean,
	holdSession: string | undefined,
): WorktreePlan {
	if (!hold) return worktree;
	return { ...worktree, hold: true, ...(holdSession === undefined ? {} : { holdSession }) };
}

/** The joined hold's seeded metadata, or undefined when this run joins none. */
export async function joinRequested(
	plan: RunPlan,
	runId: string,
	{ holdRunId, holdSession }: HoldRequest,
): Promise<undefined | WorktreeMetadataSession> {
	if (holdRunId === undefined) return undefined;
	if (holdSession === undefined) throw new Error('--hold-run requires --hold-session.');
	const { projectDir } = plan;
	return prepareJoinedRun(plan, { holdRunId, holdSession, projectDir, runId });
}
