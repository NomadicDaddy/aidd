import type { suggestions } from '../../db/schema.ts';
import type { RecipeDefinition, RecipeHoldOption } from '../../types.ts';
import type { RecipeService } from '../recipeService.ts';

import {
	buildSuggestionRunLaunchRequest,
	parseSuggestedArgs,
} from '../director/suggestionRequest.ts';
import { resolveRecipeReference } from '../recipeService.ts';
import { recipeHoldOption } from './heldRecipe.ts';
import { type HoldCatalog, modeRefusal } from './heldStep.ts';

// What the panel's launch forms can offer under "Hold for review", from the rules a launch is checked
// by. One pass over many recipes reads each recipe and each skill once.

type Suggestion = typeof suggestions.$inferSelect;

function snapshotCatalog(service: HoldCatalog, recipes: RecipeDefinition[]): HoldCatalog {
	const skills = new Map<string, ReturnType<HoldCatalog['findSkill']>>();
	return {
		findRecipeByName: async (name) => resolveRecipeReference(recipes, name),
		findSkill: (id) => {
			const read = skills.get(id) ?? service.findSkill(id);
			skills.set(id, read);
			return read;
		},
	};
}

/**
 * Add to each recipe what its launch form can offer.
 * @param service The recipe service.
 * @param recipes Every recipe, as the service lists them.
 * @returns The recipes with their hold option.
 */
export async function withHoldOptions(
	service: HoldCatalog,
	recipes: RecipeDefinition[],
): Promise<({ holdOption: RecipeHoldOption } & RecipeDefinition)[]> {
	const catalog = snapshotCatalog(service, recipes);
	return Promise.all(
		recipes.map(async (recipe) => ({
			...recipe,
			holdOption: await recipeHoldOption(recipe, catalog),
		})),
	);
}

async function suggestionHoldOption(
	suggestion: Suggestion,
	catalog: HoldCatalog,
): Promise<RecipeHoldOption> {
	if (suggestion.suggestedRecipe === null) {
		const { mode = 'coding' } = buildSuggestionRunLaunchRequest(suggestion, '');
		const reason = modeRefusal(mode);
		return {
			required: false,
			...(reason === undefined ? {} : { unavailable: `it ${reason}` }),
		};
	}
	const recipe = await catalog.findRecipeByName(suggestion.suggestedRecipe);
	// A recipe that is gone is refused at launch, with or without a hold.
	if (recipe === undefined) return { required: false };
	const defaults = recipe.parameters.flatMap(({ defaultValue, name }) =>
		defaultValue === undefined ? [] : [[name, defaultValue] as const],
	);
	const args = parseSuggestedArgs(suggestion.suggestedArgs);
	return recipeHoldOption(recipe, catalog, { ...Object.fromEntries(defaults), ...args });
}

/**
 * Add to each suggestion that can still be launched what its row can offer.
 * @param service The recipe service.
 * @param rows The suggestions.
 * @returns The same rows in the same order.
 */
export async function suggestionsWithHoldOptions<T extends Suggestion>(
	service: HoldCatalog & Pick<RecipeService, 'listRecipes'>,
	rows: T[],
): Promise<({ holdOption?: RecipeHoldOption } & T)[]> {
	const launchable = (row: T): boolean => row.status === 'pending' && row.projectId !== null;
	if (!rows.some(launchable)) return rows;
	const catalog = snapshotCatalog(service, await service.listRecipes());
	return Promise.all(
		rows.map(async (row) =>
			launchable(row)
				? { ...row, holdOption: await suggestionHoldOption(row, catalog) }
				: row,
		),
	);
}
