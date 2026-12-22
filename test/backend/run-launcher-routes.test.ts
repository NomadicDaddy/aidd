import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { WebContext } from '../../backend/src/context.ts';
import type { TelemetryService } from '../../backend/src/services/telemetryService.ts';

import { pipelineSessions, runs } from '../../backend/src/db/schema.ts';
import { encodeProjectId } from '../../backend/src/paths.ts';
import { createRunsRoutes } from '../../backend/src/routes/runs.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { createTestServer } from './_helpers/web-test-server.ts';

/**
 * Every panel route that launches work names who is launching. A request that names nobody is
 * refused with a 400 that says so, before anything is written: no run, no session, no project row
 * or folder, and no change under the project's `.aidd`.
 */

function post(path: string, body?: unknown): Request {
	return new Request(`http://127.0.0.1:3210${path}`, {
		...(body === undefined
			? {}
			: { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
		method: 'POST',
	});
}

async function treeHash(dir: string): Promise<string> {
	const hash = createHash('sha256');
	const walk = async (current: string): Promise<void> => {
		for (const entry of (await readdir(current, { withFileTypes: true })).sort((a, b) =>
			a.name.localeCompare(b.name),
		)) {
			const full = join(current, entry.name);
			hash.update(full);
			if (entry.isDirectory()) await walk(full);
			else hash.update(await readFile(full));
		}
	};
	await walk(dir);
	return hash.digest('hex');
}

describe('launch routes that name nobody', () => {
	let workspace = '';
	let projectDir = '';
	let server: Awaited<ReturnType<typeof createTestServer>>;

	beforeAll(async () => {
		workspace = await testTempDir('aidd-launcher-routes-');
		const rootDir = join(workspace, 'aidd-root');
		await mkdir(join(rootDir, 'frontend', 'dist'), { recursive: true });
		await writeFile(join(rootDir, 'frontend', 'dist', 'index.html'), '<div id="root"></div>');
		projectDir = join(workspace, 'sample-project');
		await mkdir(join(projectDir, '.aidd'), { recursive: true });
		await writeFile(join(projectDir, '.aidd', 'spec.md'), '# Sample\n');
		server = await createTestServer(rootDir, workspace);
	});

	afterAll(async () => {
		server.runService.markDisposed();
		await server.database.close();
		await removeTempTree(workspace);
	});

	// All fifteen, each with a body that is otherwise valid, so the only thing wrong is the launcher.
	const routes = (): [string, unknown][] => {
		const id = encodeProjectId(projectDir);
		return [
			['/api/v1/runs', { projectDir }],
			['/api/v1/runs/directive', { executionIntent: 'review-only', projectDir, prompt: 'x' }],
			['/api/v1/runs/run_x/continue', undefined],
			['/api/v1/audits/launch', { projectIds: [id] }],
			['/api/v1/recipes/recipe_x/launch', { projectDir }],
			['/api/v1/skills/skill_x/run', { projectDir }],
			['/api/v1/scheduled-tasks/task_x/run', undefined],
			['/api/v1/director/cycles', undefined],
			['/api/v1/director/chat/sessions/session_x/messages', { content: 'hello' }],
			['/api/v1/director/suggestions/sug_x/launch', undefined],
			['/api/v1/projects', { mode: 'fresh', name: 'never-made', root: workspace }],
			['/api/v1/projects/import', { candidateIds: [id] }],
			[`/api/v1/projects/${id}/start-implementation`, {}],
			['/api/v1/projects/init-failures/failure_x/retry', undefined],
			[`/api/v1/projects/${id}/maturity/run-next`, { slug: 'foundation' }],
		];
	};

	test('are each refused with a 400 that names the launcher, and change nothing', async () => {
		const before = await treeHash(join(projectDir, '.aidd'));
		const projectsBefore = await server.app.handle(
			new Request('http://127.0.0.1:3210/api/v1/projects'),
		);
		const listed = JSON.stringify(await projectsBefore.json());
		expect(routes()).toHaveLength(15);
		for (const [path, body] of routes()) {
			const response = await server.app.handle(post(path, body));
			const text = await response.text();
			expect({ path, status: response.status }).toEqual({ path, status: 400 });
			expect(text).toContain('launcher is required');
		}
		expect(await server.database.db.select().from(runs)).toEqual([]);
		expect(await server.database.db.select().from(pipelineSessions)).toEqual([]);
		expect(await treeHash(join(projectDir, '.aidd'))).toBe(before);
		expect(await Bun.file(join(workspace, 'never-made')).exists()).toBe(false);
		expect((await readdir(workspace)).includes('never-made')).toBe(false);
		const projectsAfter = await server.app.handle(
			new Request('http://127.0.0.1:3210/api/v1/projects'),
		);
		expect(JSON.stringify(await projectsAfter.json())).toBe(listed);
	});

	test('refuse a label the reader could be misled by, naming what is wrong', async () => {
		const cases: [unknown, string][] = [
			['', 'must not be blank'],
			[7, 'must be a string'],
			['mid\u0000nul', 'must not contain control characters'],
			['two\nlines', 'must not contain control characters'],
			['\u{1F680}'.repeat(65), 'must be at most 64 characters'],
		];
		for (const [launcher, reason] of cases) {
			const response = await server.app.handle(
				post('/api/v1/runs', { launcher, projectDir }),
			);
			expect(response.status).toBe(400);
			expect(await response.text()).toContain(reason);
		}
		expect(await server.database.db.select().from(runs)).toEqual([]);
	});

	test('pass a good label on to the work, and the run record reads it back', async () => {
		// 64 emoji is the longest label there is; the route accepts it and goes on to look for the
		// run it was asked to continue.
		const longest = await server.app.handle(
			post('/api/v1/runs/run_x/continue', { launcher: '\u{1F680}'.repeat(64) }),
		);
		expect(longest.status).not.toBe(400);

		await server.database.db.insert(runs).values({
			backend: 'native',
			id: 'run_named',
			launcher: 'nightly-agent',
			launcherSource: 'caller',
			mode: 'coding',
			projectName: 'sample-project',
			projectPath: projectDir,
			source: 'web',
			startedAt: 1,
			status: 'completed',
		});
		await server.database.db.insert(runs).values({
			backend: 'native',
			id: 'run_legacy',
			mode: 'coding',
			projectName: 'sample-project',
			projectPath: projectDir,
			source: 'web',
			startedAt: 1,
			status: 'completed',
		});
		const named = await server.app.handle(
			new Request('http://127.0.0.1:3210/api/v1/runs/run_named'),
		);
		const legacy = await server.app.handle(
			new Request('http://127.0.0.1:3210/api/v1/runs/run_legacy'),
		);
		expect(((await named.json()) as { run: { launcher: unknown } }).run.launcher).toEqual({
			label: 'nightly-agent',
			source: 'caller',
		});
		expect(((await legacy.json()) as { run: { launcher: unknown } }).run.launcher).toBeNull();
	});
});

describe('the launcher a caller names', () => {
	test('reaches the launch as the caller\u2019s claim, even when it looks derived', async () => {
		const seen: unknown[] = [];
		const app = createRunsRoutes({
			runService: {
				launchRun: async (_input: unknown, options: { launcher: unknown }) => {
					seen.push(options.launcher);
					return {
						id: 'run_1',
						mode: 'coding',
						projectName: 'demo',
						projectPath: 'd:/demo',
					};
				},
			},
			telemetryService: {
				recordStart: async () => 'inv_mock',
				reconcileInvocationFromRun: async () => {},
			} as unknown as TelemetryService,
		} as unknown as WebContext);
		const response = await app.handle(
			new Request('http://localhost/api/v1/runs', {
				body: JSON.stringify({ launcher: '  schedule:7 ', projectDir: 'd:/demo' }),
				headers: { 'content-type': 'application/json' },
				method: 'POST',
			}),
		);
		expect(response.status).toBe(200);
		expect(seen).toEqual([{ label: 'schedule:7', source: 'caller' }]);
	});
});
