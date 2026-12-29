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
 * work, and whether the record its coding step names can be built.
 *
 * Only the first step that names a record is asked about. What a later one can build depends on what
 * the steps before it do, so its own run answers when it starts.
 * @param launch The launch.
 * @returns True when the session holds.
 * @throws {HttpError} When it can't be launched this way. Nothing has run.
 */
export async function checkRecipeLaunch(launch: RecipeLaunch): Promise<boolean> {
	const { catalog, parameters, projectDir, recipe } = launch;
	const hold = await recipeHolds(launch);
	for (const one of await stepsOf(recipe, parameters, catalog)) {
		if (one.unmet || one.onlyHeld || (hold && one.skipped)) continue;
		const name = stepRecord(one, projectDir);
		if (name === undefined) continue;
		await refuseUnbuildableRecord(projectDir, name);
		break;
	}
	return hold;
}
