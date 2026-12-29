import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { RecipeStepDefinition } from '../../backend/src/types.ts';
import type { RunLaunchRequest } from '../../backend/src/types/run.ts';

import { invocationEvents, pipelineSessions, runs } from '../../backend/src/db/schema.ts';
import { refuseUnbuildableRun } from '../../backend/src/services/run/namedRecord.ts';
import { buildLaunchCommand } from '../../backend/src/services/runLauncher.ts';
import { namedRefusals, seedRefusalProject, treeHash } from '../_helpers/record-refusals.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { createTestServer } from './_helpers/web-test-server.ts';

// The launch routes of the assembled server refuse a record that can't be built with a 409 and the
// reason, and leave the database, the project's .aidd and the data directory as they were.

const repoRoot = join(import.meta.dir, '../..');
let workspace = '';
let projectDir = '';
let rootDir = '';
let server: Awaited<ReturnType<typeof createTestServer>>;

const coding = (configJson: RecipeStepDefinition['configJson']) => ({
	configJson,
	id: 'build',
	name: 'Build it',
	stepType: 'aidd-cli' as const,
});

beforeAll(async () => {
	workspace = await testTempDir('aidd-refused-launch-');
	rootDir = join(workspace, 'aidd-root');
	await mkdir(join(rootDir, 'frontend', 'dist'), { recursive: true });
	await writeFile(join(rootDir, 'frontend', 'dist', 'index.html'), '<div id="root"></div>');
	await mkdir(join(rootDir, 'recipes'), { recursive: true });
	await mkdir(join(rootDir, 'cli', 'src'), { recursive: true });
	await writeFile(join(rootDir, 'cli', 'src', 'index.ts'), 'process.exit(1);\n');
	projectDir = join(workspace, 'sample-project');
	await seedRefusalProject(projectDir);
	server = await createTestServer(rootDir, workspace);
	const parameters = [{ defaultValue: '', name: 'feature' }];
	const steps = [coding({ feature: '{feature}' })];
	await server.recipeService.writeRecipe({ id: 'build', name: 'build', parameters, steps });
});

afterAll(async () => {
	server.runService.markDisposed();
	await server.database.close();
	await removeTempTree(workspace);
});

function post(path: string, body: object): Promise<Response> {
	return Promise.resolve(
		server.app.handle(
			new Request(`http://127.0.0.1:3210/api/v1${path}`, {
				body: JSON.stringify({ launcher: 'test', projectDir, ...body }),
				headers: { 'content-type': 'application/json' },
				method: 'POST',
			}),
		),
	);
}

async function state() {
	const { db } = server.database;
	return {
		aidd: await treeHash(join(projectDir, '.aidd')),
		data: (await readdir(join(workspace, 'data'), { recursive: true }))
			.filter((name) => /run-logs|worktrees/u.test(name))
			.sort(),
		invocations: await db.select().from(invocationEvents),
		runs: await db.select().from(runs),
		sessions: await db.select().from(pipelineSessions),
	};
}

async function expectRefused(path: string, body: object, name: string, sentence: string) {
	const before = await state();
	const response = await post(path, body);
	const answer: unknown = await response.json();
	expect({ answer, status: response.status }).toEqual({
		answer: { code: 'record_refused', error: sentence, record: name },
		status: 409,
	});
	expect(await state()).toEqual(before);
	expect(before.runs).toEqual([]);
	expect(before.sessions).toEqual([]);
}

describe('a launch that names a record that can’t be built', () => {
	for (const { name, sentence } of namedRefusals) {
		test(`${name}: the run route and the recipe route answer 409 with the reason`, async () => {
			await expectRefused('/runs', { feature: name, mode: 'coding' }, name, sentence);
			const parameters = { feature: name };
			await expectRefused('/recipes/build/launch', { parameters }, name, sentence);
		});
	}

	test('is refused however the run names it', async () => {
		const [{ name, sentence } = { name: '', sentence: '' }] = namedRefusals;
		for (const body of [
			{ extraArgs: `--feature ${name}` },
			{ filterBy: 'id', filterValue: name },
			{ extraArgs: `--filter-by id --filter ${name}` },
		])
			await expectRefused('/runs', body, name, sentence);
	});
});

describe('a launch that names no record', () => {
	// The launch would go on to start a run, so what is asked here is the check itself.
	const check = async (input: Partial<RunLaunchRequest>) => {
		const command = await buildLaunchCommand(repoRoot, { projectDir, ...input }, 'native');
		const before = await treeHash(join(projectDir, '.aidd'));
		await refuseUnbuildableRun(projectDir, command.parsed);
		expect(await treeHash(join(projectDir, '.aidd'))).toBe(before);
	};

	test('is let through, and so is one that names a record it can build', async () => {
		await check({});
		await check({ feature: 'buildable' });
		await check({ feature: 'id-finding' });
		await check({ filterBy: 'id', filterValue: 'fin*' });
		await check({ filterBy: 'status', filterValue: 'missing' });
	});

	test('an audit, a validation and a directive are never asked about one', async () => {
		await check({ auditNames: ['SECURITY'], feature: 'missing', mode: 'audit' });
		await check({ feature: 'missing', mode: 'validate' });
		await check({ feature: 'missing', mode: 'directive', prompt: 'Look around.' });
		await expect(check({ feature: 'missing' })).rejects.toThrow("Record 'missing'");
	});
});
