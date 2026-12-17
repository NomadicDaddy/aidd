import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { RecipeStepDefinition } from '../../backend/src/types.ts';

import {
	coding,
	ended,
	endRun,
	type HeldPipeline,
	holdWork,
	landLine,
	launched,
	pinOf,
	withHeldPipeline,
} from './_helpers/held-pipeline.ts';

// A recipe edited after its launch was checked. Each step is checked again as it starts, so a
// session never runs one its hold doesn't allow (worktree-hold-launch-and-recipe-steps criterion 2).

const ONE = { file: 'first.txt', record: 'one' };
const call: RecipeStepDefinition = {
	configJson: { recipeName: 'inner' },
	id: 'call',
	name: 'call',
	onFailure: 'continue',
	stepType: 'recipe-ref',
};

const leaks = (name: string): RecipeStepDefinition =>
	coding(name, { configJson: { command: 'touch ../leaked' }, stepType: 'shell' });
const leaked = (h: HeldPipeline) => existsSync(join(dirname(h.projectDir), 'leaked'));
const writeInner = (h: HeldPipeline, step: RecipeStepDefinition) =>
	h.recipeService.writeRecipe({ id: 'inner', name: 'inner', parameters: [], steps: [step] });

const EDITS: [string, RecipeStepDefinition, string][] = [
	['a shell step', { ...leaks('bad'), onFailure: 'continue' }, '“bad” is a shell step'],
	['a hook', coding('bad', { preHookJson: { command: 'touch ../leaked' } }), '“bad” has a hook'],
	// The rule launch applies to {heldBase} holds as each step starts (Roger on 76a14a2e).
	[
		'{heldBase} in an ordinary step',
		coding('bad', { configJson: { prompt: 'since {heldBase}' }, onFailure: 'continue' }),
		'“bad” uses {heldBase}, so it needs whenHeld: "only"',
	],
	[
		'{heldBase} passed on to another recipe',
		{
			...call,
			configJson: { params: { since: '{heldBase}' }, recipeName: 'other' },
			name: 'bad',
		},
		'“bad” passes {heldBase} to another recipe',
	],
];

describe('a recipe edited while its session is going', () => {
	test.each(EDITS)(
		'%s added to a nested recipe never runs in a held session',
		async (_, step, why) => {
			await withHeldPipeline(async (h) => {
				await writeInner(h, coding('fine'));
				const steps = [coding('first'), call, coding('last')];
				const session = await h.launch({ id: 'outer', name: 'outer', steps }, true);
				await launched(h, 1);
				await writeInner(h, step);
				const head = await holdWork(h, 1, ONE);
				await ended(h, session.id, 'completed_with_failures');
				expect(leaked(h)).toBe(false);
				expect(h.runs.options).toHaveLength(1);
				const { errorMessage } = (await h.session(session.id))!;
				expect(errorMessage).toContain(why);
				// The first step's work is still held, and the error says how to land it.
				expect(await pinOf(h)).toMatchObject({ head });
				expect(errorMessage).toContain(landLine(h));
				const bad = (await h.steps(session.id)).find((row) => row.stepName === 'bad');
				expect(bad?.errorMessage).toContain(landLine(h));
			});
		},
		60_000,
	);

	test('a skill broken meanwhile ends a held session, naming the branch', async () => {
		await withHeldPipeline(async (h) => {
			const path = join(dirname(h.projectDir), 'root/skills/tidy/SKILL.md');
			const write = (metadata: string) =>
				Bun.write(
					path,
					`---\nname: tidy\ndescription: d\nmetadata:${metadata}\n---\n\n# Tidy\n`,
				);
			await write('\n    aidd-category: general');
			const tidy = coding('tidy', {
				configJson: { executionIntent: 'apply-changes', skillId: 'tidy' },
				stepType: 'skill',
			});
			const steps = [coding('first'), tidy];
			const session = await h.launch({ id: 'outer', name: 'outer', steps }, true);
			await launched(h, 1);
			await write(' broken');
			await holdWork(h, 1, ONE);
			await ended(h, session.id, 'completed_with_failures');
			expect(h.runs.options).toHaveLength(1);
			const { errorMessage } = (await h.session(session.id))!;
			expect(errorMessage).toContain("“tidy” uses a skill that couldn't be read");
			expect(errorMessage).toContain(landLine(h));
		});
	}, 60_000);

	test('a step that must hold never runs in a session that does not', async () => {
		await withHeldPipeline(async (h) => {
			await writeInner(h, coding('fine'));
			const steps = [coding('first'), { ...call, whenHeld: 'skip' as const }, coding('last')];
			const session = await h.launch({ id: 'outer', name: 'outer', steps });
			await launched(h, 1);
			await writeInner(h, coding('must', { hold: true }));
			await endRun(h, 'run_1', session.id, { exitCode: 0, status: 'completed' });
			await ended(h, session.id, 'completed_with_failures');
			expect(h.runs.options).toHaveLength(1);
			const rows = await h.steps(session.id);
			expect(rows.find(({ stepName }) => stepName === 'must')?.errorMessage).toContain(
				'“must” must hold its work for review',
			);
		});
	}, 60_000);
});
