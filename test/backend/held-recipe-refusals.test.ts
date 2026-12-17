import { beforeAll, describe, expect, test } from 'bun:test';

import type { RecipeDefinition, RecipeStepDefinition } from '../../backend/src/types.ts';

import { recipeHolds } from '../../backend/src/services/pipeline/heldRecipe.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { initProject } from '../cli/_helpers/held-run-fixture.ts';
import { coding } from './_helpers/held-pipeline.ts';

// A launch that should hold but can't keep everything off main is refused before anything runs
// (worktree-hold-launch-and-recipe-steps criterion 2).

let projectDir = '';
beforeAll(async () => {
	projectDir = await initProject(await testTempDir('aidd-held-recipe-'));
});

const config = (name: string, configJson: RecipeStepDefinition['configJson']) =>
	coding(name, { configJson });

function recipe(steps: RecipeStepDefinition[], name = 'outer'): RecipeDefinition {
	return { id: name, name, parameters: [], steps };
}

function decide(
	steps: RecipeStepDefinition[],
	extra: Partial<Parameters<typeof recipeHolds>[0]> = {},
	nested?: RecipeDefinition,
): Promise<boolean> {
	return recipeHolds({
		findRecipe: async (name) => (nested?.name === name ? nested : undefined),
		hold: true,
		metadataOnly: false,
		parameters: {},
		projectDir,
		recipe: recipe(steps),
		...extra,
	});
}

const REFUSED: [string, RecipeStepDefinition, string][] = [
	['a shell step', coding('bad', { stepType: 'shell' }), 'is a shell step'],
	['an audit step', config('bad', { auditAll: true }), "is audit, which can't hold"],
	['a named audit', config('bad', { auditNames: ['SECURITY'] }), "is audit, which can't hold"],
	['an interview step', config('bad', { interview: true }), "is interview, which can't hold"],
	['a pre-hook', coding('bad', { preHookJson: { command: 'x' } }), 'has a hook'],
	['a post-hook', coding('bad', { postHookJson: { command: 'x' } }), 'has a hook'],
	[
		'a triumvirate step',
		config('bad', { triumvirate: true }),
		"is triumvirate, which can't hold",
	],
];

describe('launching a recipe that holds its work', () => {
	for (const [what, step, reason] of REFUSED) {
		test(`is refused for ${what}, naming it, at the top level and nested`, async () => {
			await expect(decide([coding('good'), step])).rejects.toThrow(`step "bad" ${reason}`);
			const call = config('call', { recipeName: 'inner' });
			const outer = [{ ...call, stepType: 'recipe-ref' as const }];
			await expect(decide(outer, {}, recipe([step], 'inner'))).rejects.toThrow(
				`step "call > bad" ${reason}`,
			);
			// Nothing about the same recipe is refused when it doesn't hold.
			expect(await decide([step], { hold: false })).toBe(false);
			expect(await decide([{ ...step, whenHeld: 'skip' }])).toBe(true);
		});
	}

	test('is allowed for coding, validate, directive and skill steps', async () => {
		const skill = coding('skill', { configJson: { skillId: 'simplify' }, stepType: 'skill' });
		const steps = [coding('code'), config('check', { validate: true }), skill];
		expect(await decide(steps)).toBe(true);
	});

	test('happens without being asked when a step requires it, nested or not', async () => {
		const required = coding('code', { hold: true });
		expect(await decide([required], { hold: false })).toBe(true);
		const call = config('call', { recipeName: 'inner' });
		const outer = [{ ...call, stepType: 'recipe-ref' as const }];
		const inner = recipe([required], 'inner');
		expect(await decide(outer, { hold: false }, inner)).toBe(true);
		const shell = coding('bad', { stepType: 'shell' });
		await expect(decide([required, shell], { hold: false })).rejects.toThrow('step "bad"');
	});

	test('reads the nested recipe with the parameters it is given, not its defaults', async () => {
		const calls = (recipeName: string, params?: Record<string, string>) => ({
			...config('call', { recipeName, ...(params === undefined ? {} : { params }) }),
			stepType: 'recipe-ref' as const,
		});
		const recipes = [
			{
				...recipe([calls('{target}')], 'middle'),
				parameters: [{ defaultValue: 'safe', name: 'target' }],
			},
			recipe([coding('good')], 'safe'),
			recipe([coding('bad', { stepType: 'shell' })], 'unsafe'),
		];
		const findRecipe = async (name: string) => recipes.find((one) => one.name === name);
		expect(await decide([calls('middle')], { findRecipe })).toBe(true);
		const launched = decide([calls('middle', { target: 'unsafe' })], { findRecipe });
		await expect(launched).rejects.toThrow('step "call > call > bad"');
	});

	test('is refused in a metadata-only session and in a project with no commit', async () => {
		await expect(decide([coding('a')], { metadataOnly: true })).rejects.toThrow(
			'only writes .aidd',
		);
		const empty = await testTempDir('aidd-held-recipe-empty-');
		await expect(decide([coding('a')], { projectDir: empty })).rejects.toThrow('has no commit');
	});
});
