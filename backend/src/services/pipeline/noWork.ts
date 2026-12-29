import { hasUncommittedSourceMarker } from 'aidd-shared/runs/outcome';
import { parkedRecords } from 'aidd-shared/runs/parked-work';

import type { RecipeStepDefinition } from '../../types.ts';
import type { StepExecutionResult } from './types.ts';

import { readLedgerTerminalEntries } from '../run/ledgerReconcile.ts';

/**
 * The `aidd-cli` config flag that ends a recipe when its coding step builds nothing.
 *
 * Opt-in, because a later step is not always downstream of this one. `coding` reviews,
 * remediates and documents what its first step built, so with nothing built each of those steps
 * re-reviews older commits. `remediate-bugs` follows its coding pass with a validate pass over
 * completed features, which has work whether or not that coding pass found any.
 */
const SKIP_REMAINING_ON_NO_WORK = 'skipRemainingOnNoWork';

/**
 * The run's own account of why it selected nothing, when it ended `no_work`.
 *
 * Work selection happens before the agent starts, so the transcript of such a run is only the
 * launch banner, and a step showing that tail read as a run that hung. The reason the operator
 * needs — which features are blocked and which are waiting on approval — is in the run summary.
 * @param run The terminal run row.
 * @param run.status Its terminal status.
 * @param run.stopReason Why the orchestrator stopped it.
 * @param run.summary The orchestrator's closing summary.
 * @returns The summary for a completed no-work run, otherwise undefined.
 */
export function noWorkSummary(run: {
	status: string;
	stopReason: null | string;
	summary: null | string;
}): string | undefined {
	if (run.status !== 'completed' || run.stopReason !== 'no_work') return undefined;
	return run.summary?.trim() || 'No eligible work was selected.';
}

/**
 * Whether a step's config asks for its recipe to end when it finds no work.
 * @param step The recipe step.
 * @returns True when the step opts in.
 */
export function optsIntoNoWorkEnd(step: RecipeStepDefinition): boolean {
	return step.configJson[SKIP_REMAINING_ON_NO_WORK] === true;
}

/** The fields of a terminal run row that say whether it left anything for a later step. */
export interface EndedStepRun {
	filesChanged?: null | number;
	id: string;
	projectPath: string;
	status: string;
	stopReason: null | string;
	summary: null | string;
	worktreeMergeStatus?: null | string;
}

// Whether a run left something to review. Its commits are read from its own line in the project's
// run ledger; with no such line, or an unreadable one, the later steps run.
async function leftWork(run: EndedStepRun): Promise<boolean> {
	if ((run.worktreeMergeStatus ?? 'noop') !== 'noop') return true;
	if ((run.filesChanged ?? 0) > 0) return true;
	if (hasUncommittedSourceMarker(run.summary)) return true;
	const entry = (await readLedgerTerminalEntries(run.projectPath)).get(run.id);
	return entry?.commitsCreated !== 0;
}

/**
 * Why a step's run left nothing for the steps after it, in words that follow the step's name. A run
 * that parked its record and changed nothing counts as one that found no work does: a review after
 * it would read older commits.
 * @param run The terminal run row.
 * @returns The reason, or undefined when the run built something or didn't complete.
 */
export async function nothingBuilt(run: EndedStepRun): Promise<string | undefined> {
	if (run.status !== 'completed') return undefined;
	const parked = parkedRecords(run.summary).map((record) => record.id);
	if (parked.length > 0)
		return (await leftWork(run))
			? undefined
			: `parked ${parked.join(', ')} and changed nothing`;
	return run.stopReason === 'no_work' ? 'found no eligible work' : undefined;
}

/**
 * Why a finished step ends its recipe rather than handing on to the next step.
 * @param step The step that just finished.
 * @param result Its execution result.
 * @returns What {@link nothingBuilt} said, when the step's config opts into ending there.
 */
export function recipeEndReason(
	step: RecipeStepDefinition,
	result: StepExecutionResult,
): string | undefined {
	return result.ok && optsIntoNoWorkEnd(step) ? result.nothingBuilt : undefined;
}
