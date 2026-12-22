import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { eq } from 'drizzle-orm';
import { join } from 'node:path';

import type { HeldRunPin } from '../../shared/src/runs/held-pin.ts';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import { pipelineSessions, runs } from '../../backend/src/db/schema.ts';
import { launchesInWorktree } from '../../backend/src/services/run/launchHold.ts';
import { initProject } from '../cli/_helpers/held-run-fixture.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { makeLauncherRoot, makeService } from './_helpers/admission-harness.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// A run that holds its work never touches the live checkout, so admission treats it as isolated, and
// none is queued or started for a session that has ended (worktree-hold-launch-and-recipe-steps).

const PROJECT = '/proj/a';

function setup() {
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	const { commands, db } = wrapWebDatabase(sqlite);
	const session = (hold: 'closed' | 'closing' | 'open' | null, id = 'pipe') =>
		db.insert(pipelineSessions).values({
			hold,
			id,
			parametersJson: '{}',
			projectName: 'proj',
			projectPath: PROJECT,
			recipeId: 'r',
			recipeName: 'R',
			startedAt: 1,
			status: 'running',
			totalSteps: 2,
		});
	const queue = (id: string, args: string[], extra: Partial<typeof runs.$inferInsert> = {}) =>
		commands.insertQueuedRun({
			values: {
				backend: 'native',
				commandArgsJson: JSON.stringify(args),
				id,
				mode: 'validate',
				projectName: 'proj',
				projectPath: PROJECT,
				source: 'web',
				startedAt: Date.now(),
				...extra,
			},
		});
	const promote = () =>
		commands.promoteOldestQueuedRun({
			admittedAt: Date.now(),
			dataDir: '/data',
			maxConcurrentRuns: 10,
			maxConcurrentRunsPerProject: 1,
			occupiedCheckouts: [],
		});
	const row = async (id: string) => (await db.select().from(runs).where(eq(runs.id, id)))[0];
	return { db, promote, queue, row, session, sqlite };
}

const HOLD = ['--worktree', '--hold', '--hold-session', 'pipe'];

describe('admitting a run that holds its work', () => {
	test('starts a held validate run while another session works in the live checkout', async () => {
		const { promote, queue, row, session, sqlite } = setup();
		await session(null, 'other');
		await session('open');
		await queue('joined', [...HOLD, '--hold-run', 'first'], {
			pipelineSessionId: 'pipe',
			worktreeBranch: 'aidd/run-first',
			worktreePath: '/data/worktrees/first',
		});
		expect((await promote()).kind).toBe('promoted');
		expect(await row('joined')).toMatchObject({
			worktreeBranch: 'aidd/run-first',
			worktreePath: '/data/worktrees/first',
		});
		sqlite.close();
	});

	test('keeps a validate run without a hold waiting for the checkout', async () => {
		const { promote, queue, session, sqlite } = setup();
		await session(null, 'other');
		await queue('live', ['--worktree']);
		expect((await promote()).kind).toBe('none');
		sqlite.close();
	});

	test('gives the run that makes the hold a worktree of its own', async () => {
		const { promote, queue, row, session, sqlite } = setup();
		await session('open');
		await queue('first', HOLD, { pipelineSessionId: 'pipe' });
		expect((await promote()).kind).toBe('promoted');
		expect(await row('first')).toMatchObject({
			worktreeBranch: 'aidd/run-first',
			worktreePath: join('/data', 'worktrees', 'first'),
		});
		sqlite.close();
	});

	for (const hold of ['closing', 'closed'] as const) {
		test(`queues and starts nothing for a session that is ${hold}`, async () => {
			const { db, promote, queue, row, session, sqlite } = setup();
			await session('open');
			await queue('early', HOLD, { pipelineSessionId: 'pipe' });
			await db.update(pipelineSessions).set({ hold });
			expect((await queue('late', HOLD, { pipelineSessionId: 'pipe' })).kind).toBe(
				'session-ended',
			);
			expect(await row('late')).toBeUndefined();
			expect((await promote()).kind).toBe('none');
			expect((await row('early'))?.status).toBe('queued');
			sqlite.close();
		});
	}
});

describe('launching a run that holds its work', () => {
	const pin = (dir: string): HeldRunPin => ({
		base: 'a'.repeat(40),
		branch: 'aidd/run-first',
		dir,
		guarded: [],
		head: 'b'.repeat(40),
		runId: 'first',
	});

	test('passes the hold to the CLI and records the worktree it joins', async () => {
		const workspace = await testTempDir('aidd-held-launch-');
		const projectDir = await initProject(workspace);
		const { db, service, sqlite } = makeService({
			allowedRoot: workspace,
			dataDir: join(workspace, 'data'),
			rootDir: await makeLauncherRoot('console.log("ok");\n'),
		});
		const dir = join(workspace, 'wt', 'first');
		const run = await service.launchRun(
			{ backend: 'codex', mode: 'validate', projectDir },
			{
				hold: { pin: pin(dir), sessionId: 'pipe' },
				initiator: 'operator',
				launcher: TEST_LAUNCHER,
			},
		);
		const row = (await db.select().from(runs).where(eq(runs.id, run.id)))[0];
		expect(row).toMatchObject({ worktreeBranch: 'aidd/run-first', worktreePath: dir });
		const args = JSON.parse(row?.commandArgsJson ?? '[]') as string[];
		const at = args.indexOf('--hold');
		expect(args).toContain('--worktree');
		expect(args.slice(at, at + 5)).toEqual([
			'--hold',
			'--hold-session',
			'pipe',
			'--hold-run',
			'first',
		]);

		const plain = await service.launchRun(
			{ backend: 'codex', mode: 'validate', projectDir },
			{ initiator: 'operator', launcher: TEST_LAUNCHER },
		);
		const unheld = (await db.select().from(runs).where(eq(runs.id, plain.id)))[0];
		expect(unheld?.commandArgsJson).not.toContain('--hold');
		expect(unheld?.commandArgsJson).not.toContain('--worktree');
		expect(unheld?.worktreePath).toBeNull();

		await db.insert(pipelineSessions).values({
			hold: 'closing',
			id: 'pipe',
			parametersJson: '{}',
			projectName: 'proj',
			projectPath: projectDir,
			recipeId: 'r',
			recipeName: 'R',
			startedAt: 1,
			status: 'failed',
			totalSteps: 1,
		});
		const late = service.launchRun(
			{ backend: 'codex', mode: 'validate', pipelineSessionId: 'pipe', projectDir },
			{ hold: { sessionId: 'pipe' }, initiator: 'operator', launcher: TEST_LAUNCHER },
		);
		await expect(late).rejects.toThrow('The pipeline session has ended');
		service.markDisposed();
		sqlite.close();
	}, 60_000);

	test('is refused where a run would work in the live checkout instead', async () => {
		const projectDir = await initProject(await testTempDir('aidd-held-modes-'));
		const empty = await testTempDir('aidd-held-empty-');
		const ask = (mode: 'audit' | 'coding' | 'directive' | 'validate', dir = projectDir) =>
			launchesInWorktree({ hold: {}, mode, projectDir: dir, useWorktrees: false });
		for (const mode of ['coding', 'directive', 'validate'] as const)
			expect(await ask(mode)).toBe(true);
		await expect(ask('audit')).rejects.toThrow("This audit run can't hold its work");
		await expect(ask('coding', empty)).rejects.toThrow('no commit to hold work from');
	});
});
