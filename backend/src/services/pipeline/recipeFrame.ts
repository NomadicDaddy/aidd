import type { RecipeStepDefinition } from '../../types.ts';
import type { SessionHolds } from './sessionHold.ts';
import type { ExecutionContext, StepExecutionResult } from './types.ts';

// What one recipe level decides around a step: whether it runs, and whether the level ends after it.

export function shouldRunRecipeStep(
	step: RecipeStepDefinition,
	parameters: Record<string, string>,
): boolean {
	return step.when === undefined || parameters[step.when.parameter] === step.when.equals;
}

/**
 * Why a step is recorded as skipped instead of running.
 * @param holds The session's holds.
 * @param step The recipe step.
 * @param context The context at its recipe level.
 * @returns The reason, or undefined when the step runs.
 */
export async function stepSkipReason(
	holds: SessionHolds,
	step: RecipeStepDefinition,
	context: ExecutionContext,
): Promise<string | undefined> {
	if (step.when !== undefined && !shouldRunRecipeStep(step, context.parameters))
		return `Skipped: ${step.when.parameter} did not equal ${step.when.equals}`;
	return holds.skipReason(context, step);
}

/**
 * Whether a finished step ends its recipe level. A stop and a write-boundary failure always do, and
 * so does a failure that ended a held session; any other failure does unless the step says
 * `onFailure: continue`.
 * @param holds The session's holds.
 * @param step The step that finished.
 * @param context The context at its recipe level.
 * @param result Its result.
 * @returns The result to end the level with, or undefined to go on.
 */
export async function frameEnd(
	holds: SessionHolds,
	step: RecipeStepDefinition,
	context: ExecutionContext,
	result: StepExecutionResult,
): Promise<StepExecutionResult | undefined> {
	if (result.stopped || result.boundaryFailed === true) return result;
	if (await holds.isEnding(context)) return { ...result, ok: false };
	return result.ok || step.onFailure === 'continue' ? undefined : result;
}
