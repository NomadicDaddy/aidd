import type { RunPlan } from 'aidd-shared/plan/types';

import type { RunAccumulator } from './types.ts';

import { commitsNothing, refreshSkillId } from '../../prompts/compile/no-commit.ts';
import { nameCommits } from './iteration-commits.ts';

// What a run of the skill that commits nothing did about it: a commit it made anyway is reported, never
// undone, and the documents it left for the project's lead are named without counting against the run.

// The project's own documents: Markdown at the root or in a docs folder, and any README or changelog.
const documentPath = /^(?:[^/]+|(?:.+\/)?docs\/.+|.+\/(?:README|CHANGELOG))\.mdx?$/i;

/** Split the source files a run left uncommitted into documents left on purpose and everything else. */
export function splitLeftDocuments(
	plan: RunPlan,
	paths: readonly string[],
): { documents: string[]; source: string[] } {
	if (!commitsNothing(plan.prompt)) return { documents: [], source: [...paths] };
	return {
		documents: paths.filter((path) => documentPath.test(path)),
		source: paths.filter((path) => !documentPath.test(path)),
	};
}

/** Lines for the run summary and the finish notice: the documents left, and any commit made. */
export function noCommitNotes(
	plan: RunPlan,
	acc: RunAccumulator,
	documents: readonly string[],
): string[] {
	const finding = noCommitContractFinding(plan, acc);
	return [
		...(documents.length > 0
			? [
					`left ${documents.length} document(s) uncommitted for the project's lead: ${documents.join(', ')}`,
				]
			: []),
		...(finding === undefined ? [] : [finding]),
	];
}

/**
 * The finding on commits an artifact refresh made itself. aidd's own run-end commit is never among
 * them: commitsCreated holds what landed while the agent worked, so a subject proves nothing here.
 * @returns The finding, or undefined for any other run and for one that kept the contract.
 */
function noCommitContractFinding(plan: RunPlan, acc: RunAccumulator): string | undefined {
	if (!commitsNothing(plan.prompt)) return undefined;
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
