import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import type { WebContext } from '../../backend/src/context.ts';
import type { ProjectService } from '../../backend/src/services/projectService.ts';
import type { RunService } from '../../backend/src/services/runService.ts';
import type { RecipeDefinition } from '../../backend/src/types.ts';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import { directorCycles, suggestions } from '../../backend/src/db/schema.ts';
import { createDirectorRoutes } from '../../backend/src/routes/director.ts';
import { createRecipesRoutes } from '../../backend/src/routes/recipes.ts';
import { suggestionsWithHoldOptions } from '../../backend/src/services/pipeline/holdOptions.ts';
import { DirectorSuggestionService } from '../../backend/src/services/director/suggestionService.ts';
import { normalizeRecipe, recipeFilePayload } from '../../backend/src/services/recipeNormalize.ts';
import { WebSocketHub } from '../../backend/src/webSocketHub.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// Where a hold is asked for: a launch, or a recipe's own steps
// (worktree-hold-launch-and-recipe-steps criterion 1).

function post(path: string, body?: object): Request {
	return new Request(`http://localhost/api/v1${path}`, {
		method: 'POST',
		...(body === undefined
			? {}
			: { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
	});
}

async function directorHarness() {
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	const { db } = wrapWebDatabase(sqlite);
	await db.insert(directorCycles).values({ id: 'cycle', startedAt: 1, status: 'completed' });
	const asked: unknown[] = [];
	const service = new DirectorSuggestionService(
		db,
		new WebSocketHub(),
		{ resolveDiscoveredProject: async () => 'D:/p' } as unknown as ProjectService,
		{
			launchRun: async (_request: unknown, options: { hold?: object }) => {
				asked.push(options.hold);
				throw new Error('recorded');
			},
		} as unknown as RunService,
		{
			findRecipeByName: async () => ({ id: 'coding' }) as RecipeDefinition,
			launchRecipe: async ({ hold }) => {
				asked.push(hold);
				throw new Error('recorded');
			},
		},
	);
	const add = (id: string, suggestedRecipe: null | string) =>
		db.insert(suggestions).values({
			createdAt: 1,
			cycleId: 'cycle',
			description: 'd',
			id,
			projectId: 'p',
			reasoning: 'r',
			riskLevel: 'LOW',
			suggestedRecipe,
			taskType: 'feature_completion',
			title: 't',
		});
	await add('run', null);
	await add('recipe', 'coding');
	return { asked, service, sqlite };
}

describe('asking a Director launch to hold', () => {
	test('reaches the run or the recipe session, and only when a person asks', async () => {
		const { asked, service, sqlite } = await directorHarness();
		const launch = (...args: Parameters<typeof service.launchSuggestion>) =>
			service.launchSuggestion(...args).catch(() => undefined);
		const byHand = { initiator: 'operator', launcher: TEST_LAUNCHER } as const;
		await launch('run', byHand, true);
		await launch('recipe', byHand, true);
		expect(asked.splice(0)).toEqual([{}, true]);
		for (const initiator of ['operator', 'automatic'] as const) {
			await launch('run', { initiator, launcher: TEST_LAUNCHER });
			await launch('recipe', { initiator, launcher: TEST_LAUNCHER });
			expect(asked.splice(0)).toEqual([undefined, false]);
		}
		sqlite.close();
	});

	test('is an optional part of the request', async () => {
		const seen: unknown[] = [];
		const app = createDirectorRoutes({
			directorService: {
				launchSuggestion: async (...args: unknown[]) => {
					seen.push(args);
					return { claimedElsewhere: false, launch: null };
				},
			},
		} as unknown as WebContext);
		const path = '/director/suggestions/s/launch';
		const launcher = 'test';
		for (const body of [{ launcher }, { hold: true, launcher }, { hold: false, launcher }])
			expect((await app.handle(post(path, body))).status).toBe(200);
		expect(seen).toEqual([
			['s', TEST_LAUNCHER, undefined],
			['s', TEST_LAUNCHER, true],
			['s', TEST_LAUNCHER, false],
		]);
		expect((await app.handle(post(path, { hold: 'yes', launcher }))).status).not.toBe(200);
	});
});

describe('asking a recipe launch to hold', () => {
	test('passes it to the session', async () => {
		const seen: unknown[] = [];
		const app = createRecipesRoutes({
			pipelineService: {
				launchRecipe: async ({ hold }: { hold?: boolean }) => {
					seen.push(hold);
					return { id: 'pipe' };
				},
			},
		} as unknown as WebContext);
		const launcher = 'test';
		for (const body of [
			{ hold: true, launcher, projectDir: 'D:/p' },
			{ launcher, projectDir: 'D:/p' },
		])
			expect((await app.handle(post('/recipes/coding/launch', body))).status).toBe(200);
		expect(seen).toEqual([true, undefined]);
	});
});

describe('what a suggestion row can offer', () => {
	test('follows the recipe with its arguments, and the run when there is no recipe', async () => {
		const { service, sqlite } = await directorHarness();
		const [plain] = await service.listSuggestions();
		const shell: RecipeDefinition = {
			id: 'shell',
			name: 'shell',
			parameters: [{ defaultValue: 'x', name: 'what' }],
			steps: [{ configJson: {}, id: 's', name: 'build', stepType: 'shell' }],
		};
		const catalog = {
			findRecipeByName: async () => undefined,
			findSkill: async () => undefined,
			listRecipes: async () => [shell],
		};
		const rows = [
			{ ...plain!, suggestedRecipe: null },
			{ ...plain!, suggestedRecipe: null, suggestedArgs: '{"auditAll":"true"}' },
			{ ...plain!, suggestedRecipe: 'shell' },
			{ ...plain!, projectId: null },
			{ ...plain!, status: 'launched' as const },
		];
		const options = (await suggestionsWithHoldOptions(catalog, rows)).map(
			(row) => row.holdOption,
		);
		expect(options).toEqual([
			{ required: false },
			{ required: false, unavailable: 'it is an audit' },
			{
				required: false,
				unavailable: 'step “build” is a shell step, which runs in the live checkout',
			},
			undefined,
			undefined,
		]);
		sqlite.close();
	});
});

describe("a recipe step's own hold settings", () => {
	const read = (step: object) =>
		normalizeRecipe(
			{ name: 'r', steps: [{ configJson: {}, name: 's', stepType: 'aidd-cli', ...step }] },
			'r',
		);

	test('survive being read and written back', () => {
		for (const fields of [{ hold: true }, { whenHeld: 'skip' }, { whenHeld: 'only' }]) {
			const recipe = read(fields);
			expect(recipe.steps[0]).toMatchObject(fields);
			expect(recipeFilePayload(recipe).steps[0]).toMatchObject(fields);
		}
		const plain = recipeFilePayload(read({})).steps[0] ?? {};
		expect('hold' in plain || 'whenHeld' in plain).toBe(false);
	});

	test('are refused rather than dropped when they are wrong', () => {
		const skill = { configJson: { executionIntent: 'review-only' }, stepType: 'skill' };
		expect(() => read({ ...skill, hold: true })).toThrow(
			'hold can only be true, on an aidd-cli',
		);
		expect(() => read({ hold: 'yes' })).toThrow('hold can only be true');
		expect(() => read({ hold: false })).toThrow('hold can only be true');
		expect(() => read({ whenHeld: 'never' })).toThrow('whenHeld can only be "skip" or "only"');
		for (const whenHeld of ['only', 'skip'])
			expect(() => read({ hold: true, whenHeld })).toThrow("can't both");
	});

	test('leave the consolidation out of a held remediation, and document only a held one', async () => {
		for (const id of ['remediate-audit-findings', 'remediate-bugs']) {
			const path = join(import.meta.dir, '../../recipes', `${id}.json`);
			const recipe = normalizeRecipe(await Bun.file(path).json(), id);
			expect(recipe.steps.map(({ name, whenHeld }) => [name, whenHeld])).toEqual([
				[expect.any(String), undefined],
				['Validate completions', undefined],
				['Consolidate features', 'skip'],
				['Document changes', 'only'],
				['List what to look at', 'only'],
			]);
			expect(recipe.steps[3]?.configJson).toMatchObject({
				args: '{application} --since {heldBase}',
				skillId: 'document-changes',
			});
		}
	});
});
