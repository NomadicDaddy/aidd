import { readGitHead } from 'aidd-shared/lib/gitHead';

import type {
	RecipeConfigValue,
	RecipeDefinition,
	RecipeHoldOption,
	RecipeStepDefinition,
} from '../../types.ts';

import { HttpError } from '../errors.ts';
import { heldBaseMisuse } from './heldBase.ts';
import { type HoldCatalog, stepRefusal } from './heldStep.ts';
import { configString, configStringRecord, substituteConfig } from './helpers.ts';
import { shouldRunRecipeStep } from './recipeFrame.ts';
import { maxRecipeDepth } from './types.ts';

export interface RecipeStep {
	/** Its config as it would run, with the recipe's parameters filled in. */
	config: Record<string, RecipeConfigValue>;
	/** The step, with the recipes it is nested in. */
	label: string;
	/** Only a session that has held something runs it, by the same two ways. */
	onlyHeld: boolean;
	/** A session that holds leaves it out, by its own setting or that of a step it is nested in. */
	skipped: boolean;
	step: RecipeStepDefinition;
	/** Its `when`, or that of a step it is nested in, doesn't hold, so it is recorded as skipped. */
	unmet: boolean;
}

interface Frame {
	depth: number;
	onlyHeld: boolean;
	parameters: Record<string, string>;
	path: string;
	recipe: RecipeDefinition;
	skipped: boolean;
	unmet: boolean;
}

async function nestedSteps(
	frame: Frame,
	{ config, label, onlyHeld, skipped, unmet }: RecipeStep,
	catalog: HoldCatalog,
): Promise<RecipeStep[]> {
	const name = configString(config, 'recipeName') ?? '';
	const recipe = await catalog.findRecipeByName(name);
	// A missing or endlessly nested recipe fails when its step runs, as it does without a hold.
	if (!recipe || frame.depth >= maxRecipeDepth) return [];
	const defaults = Object.fromEntries(
		recipe.parameters.map(({ defaultValue, name: key }) => [key, defaultValue ?? `{${key}}`]),
	);
	const passed = { ...frame.parameters, ...configStringRecord(config, 'params') };
	const parameters = { ...defaults, ...passed };
	const path = `${label} > `;
	const depth = frame.depth + 1;
	return allSteps({ depth, onlyHeld, parameters, path, recipe, skipped, unmet }, catalog);
}

// Every step of the recipe, nested recipes included. One behind a `when` counts, since a refusal has
// to come before anything runs.
async function allSteps(frame: Frame, catalog: HoldCatalog): Promise<RecipeStep[]> {
	const steps: RecipeStep[] = [];
	for (const step of frame.recipe.steps) {
		const config = substituteConfig(step.configJson, frame.parameters);
		const skipped = frame.skipped || step.whenHeld === 'skip';
		const onlyHeld = frame.onlyHeld || step.whenHeld === 'only';
		const unmet = frame.unmet || !shouldRunRecipeStep(step, frame.parameters);
		const label = `${frame.path}${step.name}`;
		const one = { config, label, onlyHeld, skipped, step, unmet };
		steps.push(one);
		if (step.stepType === 'recipe-ref') steps.push(...(await nestedSteps(frame, one, catalog)));
	}
	return steps;
}

/**
 * Every step a recipe would reach, nested recipes included, each with its parameters filled in.
 * @param recipe The recipe.
 * @param parameters The session's resolved parameters.
 * @param catalog Where nested recipes are looked up.
 * @returns The steps in the order they run.
 */
export function stepsOf(
	recipe: RecipeDefinition,
	parameters: Record<string, string>,
	catalog: HoldCatalog,
): Promise<RecipeStep[]> {
	const own = { onlyHeld: false, skipped: false, unmet: false };
	return allSteps({ ...own, depth: 0, parameters, path: '', recipe }, catalog);
}

// A step that only a session with held work runs can't be what makes it hold.
const mustHold = ({ onlyHeld, step }: RecipeStep): boolean => step.hold === true && !onlyHeld;

const requiresHold = (steps: RecipeStep[]): boolean =>
	steps.some((one) => mustHold(one) && !one.skipped);

function refuseMisusedBase(recipe: RecipeDefinition, steps: RecipeStep[]): void {
	for (const { label, onlyHeld, step } of steps) {
		const misuse = heldBaseMisuse(step, onlyHeld);
		if (misuse !== undefined)
			throw new HttpError(`“${recipe.name}” can't start: step “${label}” ${misuse}.`, 400);
	}
}

// Why a session of these steps can't hold its work, from the first step that would get out.
async function holdRefusal(
	steps: RecipeStep[],
	metadataOnly: boolean,
	catalog: HoldCatalog,
): Promise<string | undefined> {
	if (metadataOnly) return 'it only writes .aidd, so there is nothing to hold';
	for (const { config, label, skipped, step } of steps) {
		const reason = skipped ? undefined : await stepRefusal(step, config, catalog);
		if (reason !== undefined) return `step “${label}” ${reason}`;
	}
	return undefined;
}

/**
 * What the launch form can offer for a recipe. A parameter the person still has to fill in stays
 * unknown here, so a step that depends on one is left to {@link recipeHolds} at launch.
 * @param recipe The recipe.
 * @param catalog Where nested recipes and skills are looked up.
 * @param known Parameters already decided, as a Director suggestion's all are.
 * @returns Whether its sessions always hold, and why they can't when they can't.
 */
export async function recipeHoldOption(
	recipe: RecipeDefinition,
	catalog: HoldCatalog,
	known: Record<string, string> = {},
): Promise<RecipeHoldOption> {
	const unknown = Object.fromEntries(recipe.parameters.map(({ name }) => [name, `{${name}}`]));
	const steps = await stepsOf(recipe, { ...unknown, ...known }, catalog);
	const unavailable = await holdRefusal(steps, recipe.metadataOnly === true, catalog);
	return { required: requiresHold(steps), ...(unavailable === undefined ? {} : { unavailable }) };
}

/** A recipe launch whose parameters are resolved and that has written nothing yet. */
export interface RecipeLaunch {
	catalog: HoldCatalog;
	hold: boolean;
	metadataOnly: boolean;
	parameters: Record<string, string>;
	projectDir: string;
	recipe: RecipeDefinition;
}

/**
 * Whether a recipe launch holds its work for review: the person asked, or one of its steps requires
 * it. A launch that should hold but couldn't keep everything off main is refused, naming the step.
 * So is one that doesn't hold and has a step that must, which only a session that holds leaves out.
 * @param launch The launch.
 * @param launch.catalog Where nested recipes and skills are looked up.
 * @param launch.hold Whether the person asked for it.
 * @param launch.metadataOnly Whether the session may only write `.aidd`.
 * @param launch.parameters The session's resolved parameters.
 * @param launch.projectDir The project.
 * @param launch.recipe The recipe.
 * @returns True when the session holds.
 * @throws {HttpError} When it can't be launched this way. Nothing has run.
 */
export async function recipeHolds(launch: RecipeLaunch): Promise<boolean> {
	const { catalog, parameters, projectDir, recipe } = launch;
	const steps = await stepsOf(recipe, parameters, catalog);
	refuseMisusedBase(recipe, steps);
	if (!launch.hold && !requiresHold(steps)) {
		const unmet = steps.find(mustHold);
		if (unmet === undefined) return false;
		throw new HttpError(
			`“${recipe.name}” can't start without holding its work: step “${unmet.label}” must hold, and only a session that holds leaves it out.`,
			400,
		);
	}
	const refused =
		(await holdRefusal(steps, launch.metadataOnly, catalog)) ??
		((await readGitHead(projectDir)) === undefined
			? `${projectDir} has no commit to hold work from`
			: undefined);
	if (refused !== undefined)
		throw new HttpError(`“${recipe.name}” can't hold its work for review: ${refused}.`, 400);
	return true;
}
