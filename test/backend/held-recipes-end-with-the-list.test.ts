import { expect, test } from 'bun:test';
import { join } from 'node:path';

import { recipeHoldOption, stepsOf } from '../../backend/src/services/pipeline/heldRecipe.ts';
import { configString } from '../../backend/src/services/pipeline/helpers.ts';
import { RecipeService } from '../../backend/src/services/recipeService.ts';
import { LOOK_LIST_SKILL } from '../../shared/src/runs/look-list.ts';

// A held session's page asks what the last step lists (held-work-says-what-to-look-at). aidd's own
// launch rules say which bundled recipes can hold, so a new one can't be forgotten here.

const rootDir = join(import.meta.dir, '..', '..');

test('every bundled recipe that can build and hold work ends with the list', async () => {
	const service = new RecipeService(rootDir);
	const building: string[] = [];
	const listing: string[] = [];
	for (const recipe of await service.listRecipes()) {
		const { unavailable } = await recipeHoldOption(recipe, service);
		if (unavailable !== undefined) continue;
		const steps = await stepsOf(recipe, {}, service);
		// A step that only validates builds nothing.
		const builds = steps.some(
			({ config, step }) => step.stepType === 'aidd-cli' && config['validate'] !== true,
		);
		if (!builds) continue;
		building.push(recipe.id);
		// The step that really runs last, in a recipe this one calls when that is its last step.
		const last = steps.at(-1);
		const reads =
			last?.onlyHeld === true &&
			last.step.stepType === 'skill' &&
			last.step.onFailure === 'continue' &&
			configString(last.config, 'executionIntent') === 'review-only' &&
			configString(last.config, 'skillId') === LOOK_LIST_SKILL;
		if (reads) listing.push(recipe.id);
	}
	expect(building).toContain('coding');
	expect(listing).toEqual(building);
});
