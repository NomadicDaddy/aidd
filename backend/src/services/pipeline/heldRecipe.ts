import { readGitHead } from 'aidd-shared/lib/gitHead';
import { canHold } from 'aidd-shared/runs/isolation';

import type { RecipeConfigValue, RecipeDefinition, RecipeStepDefinition } from '../../types.ts';
import type { RecipeService } from '../recipeService.ts';

import { HttpError } from '../errors.ts';
import {
	configString,
	configStringRecord,
	requestFromAiddCliStep,
	substituteConfig,
} from './helpers.ts';
import { maxRecipeDepth } from './types.ts';

type FindRecipe = RecipeService['findRecipeByName'];

interface HeldStep {
	/** Its config as it would run, with the recipe's parameters filled in. */
	config: Record<string, RecipeConfigValue>;
	/** The step, with the recipes it is nested in. */
	label: string;
	step: RecipeStepDefinition;
}

interface Frame {
	depth: number;
	parameters: Record<string, string>;
	path: string;
	recipe: RecipeDefinition;
}

async function nestedSteps(
	frame: Frame,
	{ config, label }: HeldStep,
	findRecipe: FindRecipe,
): Promise<HeldStep[]> {
	const name = configString(config, 'recipeName') ?? '';
	const recipe = await findRecipe(name);
	// A missing or endlessly nested recipe fails when its step runs, as it does without a hold.
	if (!recipe || frame.depth >= maxRecipeDepth) return [];
	const defaults = Object.fromEntries(
		recipe.parameters.map(({ defaultValue, name: key }) => [key, defaultValue ?? `{${key}}`]),
	);
	const passed = { ...frame.parameters, ...configStringRecord(config, 'params') };
	const parameters = { ...defaults, ...passed };
	const child = { depth: frame.depth + 1, parameters, path: `${label} > `, recipe };
	return heldSteps(child, findRecipe);
}

// Every step a held session would run, nested recipes included. A step it skips is left out; one
// behind a `when` counts, since a refusal has to come before anything runs.
async function heldSteps(frame: Frame, findRecipe: FindRecipe): Promise<HeldStep[]> {
	const steps: HeldStep[] = [];
	for (const step of frame.recipe.steps) {
		if (step.whenHeld === 'skip') continue;
		const config = substituteConfig(step.configJson, frame.parameters);
		const held = { config, label: `${frame.path}${step.name}`, step };
		steps.push(held);
		if (step.stepType === 'recipe-ref')
			steps.push(...(await nestedSteps(frame, held, findRecipe)));
	}
	return steps;
}

// Why a held session can't run the step: it works in the live checkout, where its changes would
// reach main unreviewed.
function refusal({ config, label, step }: HeldStep): string | undefined {
	if (step.preHookJson !== undefined || step.postHookJson !== undefined)
		return `step "${label}" has a hook, which runs in the live checkout`;
	if (step.stepType === 'shell')
		return `step "${label}" is a shell step, which runs in the live checkout`;
	if (step.stepType !== 'aidd-cli') return undefined;
	const request = requestFromAiddCliStep({ config, pipelineSessionId: '', projectDir: '' });
	const mode = request.mode ?? 'coding';
	return canHold(mode) ? undefined : `step "${label}" is ${mode}, which can't hold its work`;
}

/**
 * Whether a recipe launch holds its work for review: the person asked, or one of its steps requires
 * it. A launch that should hold but couldn't keep everything off main is refused, naming the step.
 * @param launch The launch.
 * @param launch.findRecipe Finds a nested recipe by name.
 * @param launch.hold Whether the person asked for it.
 * @param launch.metadataOnly Whether the session may only write `.aidd`.
 * @param launch.parameters The session's resolved parameters.
 * @param launch.projectDir The project.
 * @param launch.recipe The recipe.
 * @returns True when the session holds.
 * @throws {HttpError} When it should hold but can't. Nothing has run.
 */
export async function recipeHolds(launch: {
	findRecipe: FindRecipe;
	hold: boolean;
	metadataOnly: boolean;
	parameters: Record<string, string>;
	projectDir: string;
	recipe: RecipeDefinition;
}): Promise<boolean> {
	const { findRecipe, parameters, projectDir, recipe } = launch;
	const steps = await heldSteps({ depth: 0, parameters, path: '', recipe }, findRecipe);
	if (!launch.hold && !steps.some(({ step }) => step.hold === true)) return false;
	const refuse = (reason: string): never => {
		throw new HttpError(`"${recipe.name}" can't hold its work for review: ${reason}.`, 400);
	};
	if (launch.metadataOnly) refuse('the session only writes .aidd, so it has nothing to hold');
	const refused = steps.map(refusal).find((reason) => reason !== undefined);
	if (refused !== undefined) refuse(refused);
	if ((await readGitHead(projectDir)) === undefined)
		refuse(`${projectDir} has no commit to hold work from`);
	return true;
}
