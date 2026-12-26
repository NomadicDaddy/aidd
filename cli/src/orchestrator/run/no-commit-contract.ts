import type { RunPlan } from 'aidd-shared/plan/types';

import type { RunAccumulator } from './types.ts';

import { nameCommits } from './iteration-commits.ts';

// refresh-project-artifacts leaves its edits for the project's lead and commits nothing. A run of it
// that committed anyway is reported, never undone: the lead decides what happens to the commit
// (refresh-runs-make-no-commits).

const refreshSkillId = 'refresh-project-artifacts';

/** Directive mode is required as well as the skill id, as for a consolidation run: an audit flag wins
 * mode selection while the skill id survives. */
function isRefreshRun(plan: RunPlan): boolean {
	return plan.mode === 'directive' && plan.prompt.skillId === refreshSkillId;
}

/**
 * The finding on commits an artifact refresh made itself. aidd's own run-end commit is never among
 * them: commitsCreated holds what landed while the agent worked, so a subject proves nothing here.
 * @returns The finding, or undefined for any other run and for one that kept the contract.
 */
export function noCommitContractFinding(plan: RunPlan, acc: RunAccumulator): string | undefined {
	if (!isRefreshRun(plan)) return undefined;
	const proven = acc.commitsCreated.filter(({ credit }) => credit === 'proven');
	const likely = acc.commitsCreated.filter(({ credit }) => credit !== 'proven');
	const made = [
		...(proven.length > 0 ? [`made ${proven.length} commit(s): ${nameCommits(proven)}`] : []),
		...(likely.length > 0
			? [`probably made ${likely.length} commit(s): ${nameCommits(likely)}`]
			: []),
	];
	if (made.length === 0) return undefined;
	return `no_commit_contract: this ${refreshSkillId} run ${made.join(', and ')}; the skill commits nothing, and aidd left them for the project's lead`;
}
