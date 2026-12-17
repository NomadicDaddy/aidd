import { describe, expect, test } from 'bun:test';

import type { RecipeDefinition } from '../../frontend/src/api/types.ts';
import {
	collectStepErrors,
	toDrafts,
	toStep,
} from '../../frontend/src/pages/recipes/recipe-steps.ts';

describe('recipe step condition editing', () => {
	test('preserves a parameter condition through the editor draft', () => {
		const recipe: RecipeDefinition = {
			id: 'conditional',
			name: 'Conditional',
			parameters: [],
			steps: [
				{
					configJson: { command: 'bun run build' },
					id: 'build',
					name: 'Build',
					stepType: 'shell',
					when: { equals: 'false', parameter: 'stopBeforeImplementation' },
				},
			],
		};
		const draft = toDrafts(recipe)[0];
		expect(draft).toBeDefined();
		if (!draft) throw new Error('Expected recipe step draft');
		expect(collectStepErrors(draft).when).toBeNull();
		expect(toStep(draft).when).toEqual(recipe.steps[0]?.when);
	});

	test('keeps the hold settings a saved step has, which the form has no control for', () => {
		const step = { configJson: {}, id: 's', name: 'S', stepType: 'aidd-cli' } as const;
		const roundTrip = (fields: Partial<RecipeDefinition['steps'][number]>) => {
			const recipe = { id: 'r', name: 'R', parameters: [], steps: [{ ...step, ...fields }] };
			return toStep(toDrafts(recipe)[0]!);
		};
		expect(roundTrip({ hold: true })).toMatchObject({ hold: true });
		expect(roundTrip({ whenHeld: 'skip' })).toMatchObject({ whenHeld: 'skip' });
		expect(roundTrip({ whenHeld: 'only' })).toMatchObject({ whenHeld: 'only' });
		expect(Object.keys(roundTrip({}))).not.toContain('hold');
		// Only an aidd-cli step may require a hold, so changing the type in the form drops it.
		const draft = toDrafts({
			id: 'r',
			name: 'R',
			parameters: [],
			steps: [{ ...step, hold: true }],
		})[0]!;
		expect(toStep({ ...draft, stepType: 'shell' }).hold).toBeUndefined();
	});

	test('requires both halves of a condition', () => {
		const draft = toDrafts({
			id: 'unconditional',
			name: 'Unconditional',
			parameters: [],
			steps: [
				{
					configJson: {},
					id: 'step',
					name: 'Step',
					stepType: 'shell',
				},
			],
		})[0];
		expect(draft).toBeDefined();
		if (!draft) throw new Error('Expected recipe step draft');
		draft.whenParameter = 'stopBeforeImplementation';
		expect(collectStepErrors(draft).when).toBe(
			'Condition parameter and expected value must both be set',
		);
	});
});
