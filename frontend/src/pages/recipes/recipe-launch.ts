import type {
	ProjectSummary,
	RecipeDefinition,
	RecipeParameterDefinition,
} from '../../api/types.ts';

import { autoParameters } from '../../lib/recipeParameters.ts';
import { readRecordRefusal } from '../../lib/recordRefusal.ts';

/**
 * The one prerequisite every Launch button on the catalog shares.
 *
 * It lives in a module rather than beside the buttons because two files state it: the button's
 * `title`, and the notice above the results that `aria-describedby` points at. A `.tsx` that exports
 * both a component and a constant is a `react-refresh/only-export-components` error at
 * `--max-warnings 0`, so the string cannot live in RecipeGrid.tsx.
 */
export const launchHint = 'Choose a project to enable Launch';

export type RecipeLaunchProject = Pick<ProjectSummary, 'id' | 'name' | 'path'>;

export function resolveRecipeLaunchProject(
	projects: RecipeLaunchProject[],
	projectDir: string,
): null | RecipeLaunchProject {
	return projects.find((project) => project.path === projectDir) ?? null;
}

export function isRequiredRecipeParameter(parameter: RecipeParameterDefinition): boolean {
	return parameter.defaultValue === undefined && !autoParameters.has(parameter.name);
}

export function recipeLaunchBlocker(
	recipe: RecipeDefinition,
	parameters: Record<string, string>,
	projectDir: string,
): null | string {
	if (!projectDir) return 'Choose a project before starting this recipe.';
	const missing = recipe.parameters.filter(
		(parameter) =>
			isRequiredRecipeParameter(parameter) && !(parameters[parameter.name] ?? '').trim(),
	);
	if (missing.length === 0) return null;
	if (missing.length === 1)
		return `Enter ${missing[0]?.name ?? 'the required parameter'} before starting this recipe.`;
	return `Complete the required parameters (${missing.map((parameter) => parameter.name).join(', ')}) before starting this recipe.`;
}

/** Why the last launch was refused over its record, and the field that holds that record. */
export interface RecipeRecordRefusal {
	message: string;
	/** The parameter that named the record, or null when the recipe itself names it. */
	parameter: null | string;
}

interface RecipeLaunchAttempt {
	id: string;
	parameters?: Record<string, string>;
	projectDir: string;
}

/**
 * What the launch form says about a refused record. It lasts while the form still holds what was
 * refused: another project, or another value in the record's field, is a new question.
 * @param launch The launch mutation: its error and what it sent.
 * @param launch.error What the server answered.
 * @param launch.variables The launch that was refused.
 * @param form What the form holds now.
 * @returns The refusal to show, or null.
 */
export function recipeRecordRefusal(
	launch: { error: unknown; variables: RecipeLaunchAttempt | undefined },
	form: RecipeLaunchAttempt,
): null | RecipeRecordRefusal {
	const refusal = readRecordRefusal(launch.error);
	const sent = launch.variables;
	if (!refusal || sent?.id !== form.id || sent.projectDir !== form.projectDir) return null;
	const parameter = parameterHolding(refusal.record, sent.parameters);
	const changed = parameter !== null && form.parameters?.[parameter] !== refusal.record;
	return changed ? null : { message: refusal.message, parameter };
}

function parameterHolding(record: string, parameters: Record<string, string> = {}): null | string {
	return Object.keys(parameters).find((name) => parameters[name] === record) ?? null;
}

/** The refusal's message, when it belongs to this parameter's field. */
export function refusalAt(
	refusal: null | RecipeRecordRefusal | undefined,
	parameter: string,
): null | string {
	return refusal?.parameter === parameter ? refusal.message : null;
}

/** Said beside Schedule while the person's own tick keeps it off. */
export const SCHEDULE_HELD_NOTE =
	"A scheduled session can't hold its work unless the recipe requires it. Uncheck Hold for review to schedule this one.";

/**
 * Whether the person ticked Hold for review by choice, which a scheduled session can't honour.
 * @param hold Whether the box is ticked.
 * @param recipe The recipe, with the hold option the server gave it.
 * @returns True when Schedule has to be off.
 */
export function holdBlocksSchedule(hold: boolean, recipe: RecipeDefinition): boolean {
	const option = recipe.holdOption;
	return hold && option?.required !== true && option?.unavailable === undefined;
}
