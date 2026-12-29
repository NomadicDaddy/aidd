import type { RunLaunchRequest } from '../../types.ts';

import { launchedRecord, refuseUnbuildableRecord } from '../run/namedRecord.ts';
import { recipeHolds, type RecipeLaunch, type RecipeStep, stepsOf } from './heldRecipe.ts';
import { requestFromAiddCliStep } from './helpers.ts';

// Whether a step's run selects a record. A Triumvirate run does as a coding run does, unless a prompt
// says what to do.
function selectsRecord({ checkArtifacts, mode, prompt }: RunLaunchRequest): boolean {
	if (checkArtifacts) return false;
	return mode === 'coding' || (mode === 'triumvirate' && prompt === undefined);
}

// The record a step's run would select, or undefined when it selects none or takes any.
function stepRecord({ config, step }: RecipeStep, projectDir: string): string | undefined {
	if (step.stepType !== 'aidd-cli') return undefined;
	const request = requestFromAiddCliStep({ config, pipelineSessionId: '', projectDir });
	return selectsRecord(request) ? launchedRecord(request) : undefined;
}

/**
 * Everything that can refuse a recipe launch before its session is claimed: whether it can hold its
 * work, and whether the record its first step names can be built.
 *
 * Only the first step that runs is asked about. Any step before the one that names a record may file
 * or change it, so a later step's own run answers when it starts.
 * @param launch The launch.
 * @returns True when the session holds.
 * @throws {HttpError} When it can't be launched this way. Nothing has run.
 */
export async function checkRecipeLaunch(launch: RecipeLaunch): Promise<boolean> {
	const { catalog, parameters, projectDir, recipe } = launch;
	const hold = await recipeHolds(launch);
	const steps = await stepsOf(recipe, parameters, catalog);
	// A nested recipe's own steps follow it in the list; the reference itself runs nothing.
	const first = steps.find(
		({ onlyHeld, skipped, step, unmet }) =>
			step.stepType !== 'recipe-ref' && !unmet && !onlyHeld && !(hold && skipped),
	);
	const name = first && stepRecord(first, projectDir);
	if (name !== undefined) await refuseUnbuildableRecord(projectDir, name);
	return hold;
}
