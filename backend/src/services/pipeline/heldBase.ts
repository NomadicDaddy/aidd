import { heldBaseProblem } from 'aidd-shared/runs/held-branch';
import { readSessionHold } from 'aidd-shared/runs/held-session';

import type { RecipeStepDefinition } from '../../types.ts';
import type { HeldContext } from './sessionHold.ts';

// `{heldBase}` in a step's config is the commit the session's held branch left main at. A step reads
// "what this branch did" from it, so a wrong or missing one must stop the step, never widen its range.

function namesHeldBase(value: unknown): boolean {
	return JSON.stringify(value ?? null).includes('{heldBase}');
}

/**
 * Why a step may not use `{heldBase}` where it does. The launch asks, so nothing has run yet.
 * @param step The step.
 * @param onlyHeld Whether it runs only in a session that has held something, by its own setting or
 * that of a step it is nested in.
 * @returns Words that follow the step's name, or undefined when it doesn't use it or may.
 */
export function heldBaseMisuse(step: RecipeStepDefinition, onlyHeld: boolean): string | undefined {
	if (namesHeldBase([step.preHookJson, step.postHookJson])) return 'uses {heldBase} in a hook';
	if (!namesHeldBase(step.configJson)) return undefined;
	if (step.stepType === 'recipe-ref')
		return 'passes {heldBase} to another recipe, whose own steps can use it instead';
	return onlyHeld ? undefined : 'uses {heldBase}, so it needs whenHeld: "only"';
}

/**
 * The `{heldBase}` a starting step is given, read from the session's hold and checked in its worktree.
 * @param context The step's context.
 * @param step The step.
 * @returns The parameter, or nothing when the step doesn't use it.
 * @throws {Error} When there is no hold to read it from, or it doesn't bound the branch's own work.
 */
export async function heldBaseParameter(
	context: HeldContext,
	step: RecipeStepDefinition,
): Promise<{ heldBase?: string }> {
	if (!namesHeldBase(step.configJson)) return {};
	const refuse = (reason: string): Error =>
		new Error(`Step “${step.name}” needs {heldBase}, but ${reason}. Nothing of it ran.`);
	if (context.hold !== true) throw refuse("this session doesn't hold its work");
	const hold = await readSessionHold(context.projectDir, context.sessionId);
	if (hold.kind === 'ended') throw refuse(hold.reason);
	if (hold.kind === 'none') throw refuse('this session has held nothing');
	const problem = await heldBaseProblem(hold.pin);
	if (problem !== undefined) throw refuse(problem);
	return { heldBase: hold.pin.base };
}
