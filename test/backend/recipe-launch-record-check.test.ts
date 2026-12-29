import { beforeAll, describe, expect, test } from 'bun:test';

import type { RecipeDefinition, RecipeStepDefinition } from '../../backend/src/types.ts';

import { checkRecipeLaunch } from '../../backend/src/services/pipeline/launchChecks.ts';
import { initProject } from '../cli/_helpers/held-run-fixture.ts';
import { seedRefusalProject } from '../_helpers/record-refusals.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { coding } from './_helpers/held-pipeline.ts';

// Which step of a recipe is asked about its record before the session starts.

const REFUSED = "Record 'finished' is already completed.";
let projectDir = '';
beforeAll(async () => {
	projectDir = await initProject(await testTempDir('aidd-recipe-record-'));
	await seedRefusalProject(projectDir);
});

const step = (
	configJson: RecipeStepDefinition['configJson'],
	extra: Partial<RecipeStepDefinition> = {},
) => coding('build', { configJson, ...extra });

const names = { feature: '{feature}' };
const nested = (extra: Partial<RecipeStepDefinition> = {}) =>
	step(
		{ params: { target: '{feature}' }, recipeName: 'inner' },
		{ stepType: 'recipe-ref', ...extra },
	);
const inner: RecipeDefinition = {
	id: 'inner',
	name: 'inner',
	parameters: [{ name: 'target' }],
	steps: [step({ feature: '{target}' })],
};

function launch(steps: RecipeStepDefinition[], feature = 'finished', hold = false) {
	return checkRecipeLaunch({
		catalog: {
			findRecipeByName: async (name) => (name === 'inner' ? inner : undefined),
			findSkill: async () => undefined,
		},
		hold,
		metadataOnly: false,
		parameters: { feature },
		projectDir,
		recipe: { id: 'outer', name: 'outer', parameters: [{ name: 'feature' }], steps },
	});
}

describe('a recipe launch', () => {
	test('is refused when its coding step, own or nested, names a record it can’t build', async () => {
		await expect(launch([step(names)])).rejects.toThrow(REFUSED);
		await expect(launch([nested()])).rejects.toThrow(REFUSED);
		const byId = step({ filterBy: 'id', filterValue: '{feature}' });
		await expect(launch([byId], 'id-finished')).rejects.toThrow(REFUSED);
		expect(await launch([step(names)], 'buildable')).toBe(false);
		expect(await launch([step(names)], '')).toBe(false);
	});

	test('never reads a parameter that no coding step uses as a record', async () => {
		expect(await launch([step({})])).toBe(false);
		expect(await launch([step({ prompt: 'Review {feature}.' })])).toBe(false);
		expect(await launch([step({ ...names, validate: true })])).toBe(false);
		expect(await launch([step({ ...names, auditNames: ['SECURITY'] })])).toBe(false);
		const shell = step({ command: 'echo {feature}' }, { stepType: 'shell' });
		expect(await launch([shell])).toBe(false);
	});

	test('leaves out a step this session won’t run', async () => {
		const when = { equals: 'other', parameter: 'feature' };
		expect(await launch([step(names, { when })])).toBe(false);
		expect(await launch([nested({ when })])).toBe(false);
		expect(await launch([step(names, { whenHeld: 'only' })])).toBe(false);
		const skipped = step(names, { whenHeld: 'skip' });
		expect(await launch([skipped, step({})], 'finished', true)).toBe(true);
		await expect(launch([skipped, step({})])).rejects.toThrow(REFUSED);
		await expect(launch([step({}, { when }), step(names)])).rejects.toThrow(REFUSED);
	});

	test('leaves a record to its own run when a step before it could file or change it', async () => {
		expect(await launch([step({ prompt: 'File the record.' }), step(names)])).toBe(false);
		expect(await launch([step({}), nested()], 'missing')).toBe(false);
		const shell = step({ command: 'echo' }, { stepType: 'shell' });
		expect(await launch([shell, step(names)])).toBe(false);
	});

	test('asks only about the first step, as later answers depend on it', async () => {
		const steps = [step({ feature: 'buildable' }), step({ feature: 'two-open' })];
		expect(await launch(steps)).toBe(false);
		await expect(launch([...steps].reverse())).rejects.toThrow("'two-open' waits for 2 other");
	});
});
