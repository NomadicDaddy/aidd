export const FEATURE_COVERAGE_AUDIT_RECIPE = 'feature-coverage-audit';

/**
 * Recipes the Director never starts, from a cycle or from chat: a person launches them with the
 * suggestion's Launch button. This list outranks `allowedRecipes`, so naming one of these in a
 * configured allow-list has no effect. feature-coverage-audit rewrites feature records, which reach
 * main only through a reviewed change, so an unattended run must never make one.
 */
export const MANUAL_ONLY_RECIPES: readonly string[] = [FEATURE_COVERAGE_AUDIT_RECIPE];

/**
 * The refusal text for a manual-only recipe, shared by cycle auto-launch and Director chat.
 *
 * @param recipe The refused recipe's name.
 * @returns The reason shown to the operator.
 */
export function manualOnlyRecipeReason(recipe: string): string {
	return (
		`Recipe ${recipe} changes feature records, so a person launches it with the suggestion's ` +
		'Launch button, whatever the auto-launch allow-list says.'
	);
}

/**
 * Why cycle auto-launch may not start a suggestion's recipe: the manual-only list first, then the
 * allow-list.
 *
 * @param recipe The suggestion's recipe, or null for a plain run.
 * @param allowedRecipes The configured auto-launch allow-list.
 * @returns The refusal reason, or null for a plain run or an allowed recipe.
 */
export function recipeRefusalReason(
	recipe: null | string,
	allowedRecipes: readonly string[],
): null | string {
	if (!recipe) return null;
	// A recipe-backed suggestion starts a pipeline session rather than a single run: several steps,
	// remediation of its own, and as many runs as the recipe has stages. Every other auto-launch
	// bound is written against one run in one project and none of them can express that difference,
	// so the allow-list is where it is held.
	//
	// It is an allow-list rather than a block-list on purpose. The recipes prioritized work names
	// differ by an order of magnitude in what they set off — `coding` is four flat steps against one
	// named feature, `project-intake` is nine steps wrapping five nested recipes — and refusing on
	// absence is also what makes a recipe name the model invented safe without a lookup: it simply
	// is not in the list. The bound this replaced refused every recipe, which read as a narrow
	// exception and was in fact the whole population: 3,152 of 3,161 real suggestions name one.
	//
	// MANUAL_ONLY_RECIPES outranks the allow-list, so it is checked first.
	if (MANUAL_ONLY_RECIPES.includes(recipe)) return manualOnlyRecipeReason(recipe);
	if (allowedRecipes.includes(recipe)) return null;
	return `Recipe ${recipe} is not one the Director may start on its own; a person launches this one.`;
}
