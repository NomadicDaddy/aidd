import { beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import type { RecipeDefinition, RecipeStepDefinition } from '../../backend/src/types.ts';
import type { SkillDefinition } from '../../shared/src/skills/definition.ts';

import { recipeHoldOption, recipeHolds } from '../../backend/src/services/pipeline/heldRecipe.ts';
import { holdMismatch } from '../../backend/src/services/pipeline/heldStep.ts';
import { withHoldOptions } from '../../backend/src/services/pipeline/holdOptions.ts';
import { RecipeService } from '../../backend/src/services/recipeService.ts';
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

const SKILLS = new Map<string, Record<string, string>>([
	['publish', { 'aidd-outside-project': 'publishes the work' }],
	['simplify', {}],
	['sweep', { 'aidd-run': 'audit' }],
]);

function catalogOf(recipes: RecipeDefinition[]) {
	return {
		findRecipeByName: async (name: string) => recipes.find((one) => one.name === name),
		findSkill: async (id: string) => {
			const metadata = SKILLS.get(id);
			return metadata && ({ id, metadata } as unknown as SkillDefinition);
		},
	};
}

function decide(
	steps: RecipeStepDefinition[],
	extra: Partial<Parameters<typeof recipeHolds>[0]> = {},
	nested?: RecipeDefinition,
): Promise<boolean> {
	return recipeHolds({
		catalog: catalogOf(nested === undefined ? [] : [nested]),
		hold: true,
		metadataOnly: false,
		parameters: {},
		projectDir,
		recipe: recipe(steps),
		...extra,
	});
}

const skill = (skillId: string) => coding('bad', { configJson: { skillId }, stepType: 'skill' });

const REFUSED: [string, RecipeStepDefinition, string][] = [
	['a skill that runs as an audit', skill('sweep'), 'is an audit'],
	['a skill that publishes', skill('publish'), 'publishes the work'],
	['a shell step', coding('bad', { stepType: 'shell' }), 'is a shell step'],
	['an audit step', config('bad', { auditAll: true }), 'is an audit'],
	['a named audit', config('bad', { auditNames: ['SECURITY'] }), 'is an audit'],
	['an interview step', config('bad', { interview: true }), 'is an interview'],
	['a pre-hook', coding('bad', { preHookJson: { command: 'x' } }), 'has a hook'],
	['a post-hook', coding('bad', { postHookJson: { command: 'x' } }), 'has a hook'],
	['a triumvirate step', config('bad', { triumvirate: true }), 'is a Triumvirate run'],
];

describe('launching a recipe that holds its work', () => {
	for (const [what, step, reason] of REFUSED) {
		test(`is refused for ${what}, naming it, at the top level and nested`, async () => {
			await expect(decide([coding('good'), step])).rejects.toThrow(`step “bad” ${reason}`);
			const call = config('call', { recipeName: 'inner' });
			const outer = [{ ...call, stepType: 'recipe-ref' as const }];
			await expect(decide(outer, {}, recipe([step], 'inner'))).rejects.toThrow(
				`step “call > bad” ${reason}`,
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
		await expect(decide([required, shell], { hold: false })).rejects.toThrow('step “bad”');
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
		const catalog = catalogOf(recipes);
		expect(await decide([calls('middle')], { catalog })).toBe(true);
		const launched = decide([calls('middle', { target: 'unsafe' })], { catalog });
		await expect(launched).rejects.toThrow('step “call > call > bad”');
	});

	test('is refused in a metadata-only session and in a project with no commit', async () => {
		await expect(decide([coding('a')], { metadataOnly: true })).rejects.toThrow(
			'only writes .aidd',
		);
		const empty = await testTempDir('aidd-held-recipe-empty-');
		await expect(decide([coding('a')], { projectDir: empty })).rejects.toThrow('has no commit');
	});
});

describe('a step that runs only when something is held', () => {
	const only = { whenHeld: 'only' as const };
	const call = {
		...config('call', { recipeName: 'inner' }),
		stepType: 'recipe-ref' as const,
	};

	test('is checked by a launch that holds and ignored by one that doesn’t', async () => {
		const shell = coding('bad', { stepType: 'shell', ...only });
		await expect(decide([coding('good'), shell])).rejects.toThrow('step “bad”');
		expect(await decide([shell], { hold: false })).toBe(false);
	});

	test('never makes a session hold, or refuses one that doesn’t, by what it calls', async () => {
		const inner = recipe([coding('must', { hold: true })], 'inner');
		const steps = [coding('first'), { ...call, ...only }];
		expect(await decide(steps, { hold: false }, inner)).toBe(false);
		expect(await decide(steps, {}, inner)).toBe(true);
	});

	test('is the only kind that may use {heldBase}, itself or in what it calls', async () => {
		const uses = config('doc', { prompt: 'since {heldBase}' });
		const inner = recipe([uses], 'inner');
		for (const hold of [true, false]) {
			await expect(decide([uses], { hold })).rejects.toThrow('step “doc” uses {heldBase}');
			const skipped = { ...uses, whenHeld: 'skip' as const };
			await expect(decide([skipped], { hold })).rejects.toThrow('uses {heldBase}');
			await expect(decide([call], { hold }, inner)).rejects.toThrow('“call > doc” uses');
			expect(await decide([{ ...uses, ...only }], { hold })).toBe(hold);
			expect(await decide([{ ...call, ...only }], { hold }, inner)).toBe(hold);
		}
		const passed = { recipeName: 'inner', params: { since: '{heldBase}' } };
		const passing = { ...call, configJson: passed, ...only };
		await expect(decide([passing], {}, inner)).rejects.toThrow('passes {heldBase}');
		const hooked = coding('hook', { postHookJson: { command: '{heldBase}' }, ...only });
		await expect(decide([hooked], { hold: false })).rejects.toThrow('in a hook');
	});
});

describe('a launch that does not hold', () => {
	test('is refused when a step must hold and only a held session leaves it out', async () => {
		const call = {
			...config('call', { recipeName: 'inner' }),
			stepType: 'recipe-ref' as const,
		};
		const inner = recipe([coding('must', { hold: true })], 'inner');
		const steps = [coding('first'), { ...call, whenHeld: 'skip' as const }];
		await expect(decide(steps, { hold: false }, inner)).rejects.toThrow(
			'step “call > must” must hold',
		);
		expect(await decide(steps, {}, inner)).toBe(true);
	});

	test('a step that must hold, or that can’t, is refused as it starts', async () => {
		const must = coding('must', { hold: true });
		const shell = coding('bad', { stepType: 'shell' });
		const check = (hold: boolean, step: RecipeStepDefinition) =>
			holdMismatch(hold, step, step.configJson, catalogOf([]));
		expect(await check(false, must)).toContain('“must” must hold its work');
		expect(await check(true, must)).toBeUndefined();
		expect(await check(true, shell)).toContain('“bad” is a shell step');
		expect(await check(false, shell)).toBeUndefined();
	});
});

describe('what the launch form can offer', () => {
	const service = new RecipeService(join(import.meta.dir, '../..'));

	test('is worked out for every bundled recipe, from its own steps and skills', async () => {
		const recipes = await withHoldOptions(service, await service.listRecipes());
		const options = new Map(recipes.map(({ holdOption, id }) => [id, holdOption]));
		expect(options.get('coding')).toEqual({ required: false });
		expect(options.get('remediate-bugs')).toEqual({ required: false });
		expect(options.get('ship-changes')?.unavailable).toMatch(/^step “.+” publishes the work$/u);
		for (const id of ['spernakit-dance', 'spernakit-dance-resume'])
			expect(options.get(id)?.unavailable).toMatch(/^step “.+” changes other projects too$/u);
		expect(options.get('deploy')?.unavailable).toContain('is a shell step');
	});

	test('one skill that can’t be read is a reason for its recipe, and hides no other', async () => {
		const uses = (id: string) => ({ ...recipe([skill(id)], id), name: id });
		const recipes = [uses('broken'), uses('simplify'), uses('also-broken')];
		const broken = {
			...catalogOf(recipes),
			findSkill: async (id: string) => {
				if (id.includes('broken')) throw new Error('metadata must be a string map');
				return catalogOf([]).findSkill(id);
			},
		};
		const reason = "step “bad” uses a skill that couldn't be read";
		const options = (await withHoldOptions(broken, recipes)).map((one) => one.holdOption);
		expect(options).toEqual([
			{ required: false, unavailable: reason },
			{ required: false },
			{ required: false, unavailable: reason },
		]);
		const launch = decide([skill('broken')], { catalog: broken });
		await expect(launch).rejects.toThrow(reason);
		expect(await decide([skill('broken')], { catalog: broken, hold: false })).toBe(false);
	});

	test('says when a nested step requires the hold, and leaves open what a parameter decides', async () => {
		const call = (recipeName: string) => ({
			...config('call', { recipeName }),
			stepType: 'recipe-ref' as const,
		});
		const catalog = catalogOf([
			recipe([coding('must', { hold: true })], 'inner'),
			recipe([coding('bad', { stepType: 'shell' })], 'unsafe'),
		]);
		expect(await recipeHoldOption(recipe([call('inner')]), catalog)).toEqual({
			required: true,
		});
		const open = {
			...recipe([call('{target}')]),
			parameters: [{ defaultValue: 'unsafe', name: 'target' }],
		};
		expect(await recipeHoldOption(open, catalog)).toEqual({ required: false });
		expect(await recipeHoldOption(open, catalog, { target: 'unsafe' })).toEqual({
			required: false,
			unavailable: 'step “call > bad” is a shell step, which runs in the live checkout',
		});
	});
});
