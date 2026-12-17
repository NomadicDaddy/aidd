import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runs } from '../../backend/src/db/schema.ts';
import { runHeldWork } from '../../backend/src/services/run/runHeld.ts';
import { landCommand } from '../../shared/src/runs/land-command.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { initProject } from '../cli/_helpers/held-run-fixture.ts';
import { land } from '../cli/_helpers/publishing-fixture.ts';
import {
	coding,
	ended,
	endRun,
	type HeldPipeline,
	holdWork,
	landFixture,
	launched,
	pinOf,
	withHeldPipeline,
} from './_helpers/held-pipeline.ts';

// worktree-hold-panel-and-recipe-stamp: a finished run's details say where its work is held. The
// holds here are real; each run's row says what the web app records for a held run.

const STEPS = { id: 'two', name: 'Two', steps: [coding('first'), coding('second')] };
const ONE = { file: 'first.txt', record: 'one' };

async function record(h: HeldPipeline, id: string, sessionId: null | string) {
	const pin = await pinOf(h);
	await h.db
		.update(runs)
		.set({ worktreeBranch: pin.branch, worktreePath: pin.dir })
		.where(eq(runs.id, id));
	return {
		id,
		pipelineSessionId: sessionId,
		projectPath: h.projectDir,
		status: 'completed' as const,
	};
}

// A session whose first step held its work and whose second added nothing to it.
async function heldSession(h: HeldPipeline): Promise<string> {
	const session = await h.launch(STEPS, true);
	await launched(h, 1);
	await holdWork(h, 1, ONE);
	await launched(h, 2);
	const nothing = { exitCode: 0, status: 'completed', worktreeMergeStatus: 'noop' };
	await endRun(h, 'run_2', session.id, nothing);
	await ended(h, session.id, 'completed');
	return session.id;
}

describe('where a run’s work is held', () => {
	test('names the branch, its head and worktree for each step, and never the command', async () => {
		await withHeldPipeline(async (h) => {
			const sessionId = await heldSession(h);
			const pin = await pinOf(h);
			const facts = { branch: pin.branch, head: pin.head, worktree: pin.dir };
			const first = await runHeldWork(h.db, await record(h, 'run_1', sessionId));
			expect(first).toEqual({ held: { ...facts, includesThisRun: true } });
			const second = await runHeldWork(h.db, await record(h, 'run_2', sessionId));
			expect(second).toEqual({ held: { ...facts, includesThisRun: false } });
		});
	}, 60_000);

	test('gives a run outside a session the command that lands it, until it lands', async () => {
		await withHeldPipeline(async (h) => {
			await heldSession(h);
			const pin = await pinOf(h);
			const alone = await record(h, 'run_1', null);
			expect((await runHeldWork(h.db, alone)).held?.command).toBe(
				landCommand(h.projectDir, 'run_1'),
			);
			await land(landFixture(h, pin), pin.head);
			expect(await runHeldWork(h.db, alone)).toEqual({});
		});
	}, 60_000);

	test('shows nothing for a run still working', async () => {
		await withHeldPipeline(async (h) => {
			await heldSession(h);
			for (const status of ['queued', 'running'] as const)
				expect(
					await runHeldWork(h.db, { ...(await record(h, 'run_1', null)), status }),
				).toEqual({});
		});
	}, 60_000);

	test('never matches another worktree or another project’s branch of the same name', async () => {
		await withHeldPipeline(async (h) => {
			const sessionId = await heldSession(h);
			const pin = await pinOf(h);
			const other = await record(h, 'run_2', sessionId);
			await h.db
				.update(runs)
				.set({ worktreePath: join(pin.dir, 'x') })
				.where(eq(runs.id, 'run_2'));
			expect(await runHeldWork(h.db, other)).toEqual({});
			const elsewhere = await initProject(await testTempDir('aidd-held-other-'));
			await h.db.update(runs).set({ worktreePath: pin.dir }).where(eq(runs.id, 'run_2'));
			expect(await runHeldWork(h.db, { ...other, projectPath: elsewhere })).toEqual({});
		});
	}, 60_000);

	test('leaves the lines out, and says so in the log, when a pin can’t be read', async () => {
		await withHeldPipeline(async (h) => {
			const sessionId = await heldSession(h);
			const run = await record(h, 'run_1', sessionId);
			await writeFile(join(h.projectDir, '.git/aidd/held/run_1.json'), 'not a pin');
			expect(await runHeldWork(h.db, run)).toEqual({});
		});
	}, 60_000);
});
