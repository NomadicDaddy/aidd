import { describe, expect, test } from 'bun:test';

import { pipelineSessions, pipelineStepResults } from '../../backend/src/db/schema.ts';
import { closeSession } from '../../cli/src/orchestrator/land/land-session.ts';
import {
	coding,
	ended,
	endRun,
	FAILED,
	type HeldPipeline,
	holdWork,
	launched,
	withHeldPipeline,
} from './_helpers/held-pipeline.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// A web restart in the middle of a session that holds its work
// (worktree-hold-launch-and-recipe-steps). The steps' work, pins and landing here are real.

const TWO_STEPS = {
	id: 'two_steps',
	name: 'Two steps',
	steps: [coding('first'), coding('second')],
};
const ONE = { file: 'first.txt', record: 'one' };
const TWO = { file: 'second.txt', record: 'two' };

async function rowsOf(h: HeldPipeline, sessionId: string) {
	return (await h.steps(sessionId)).map((row) => [row.stepName, row.status]);
}

describe('a web restart in a session that holds', () => {
	const SESSION = 'pipe_restart';

	// The rows a web process leaves when it dies with the session's first run still working.
	async function interrupted(
		h: HeldPipeline,
		hold: 'closing' | 'open',
		recipe = TWO_STEPS,
	): Promise<void> {
		await h.recipeService.writeRecipe({ ...recipe, parameters: [] });
		await h.runs.service.launchRun(
			{ mode: 'coding', projectDir: h.projectDir },
			{ hold: { sessionId: SESSION }, initiator: 'operator', launcher: TEST_LAUNCHER },
		);
		const startedAt = Date.now();
		await h.db.insert(pipelineSessions).values({
			currentStepIndex: 0,
			errorMessage: hold === 'closing' ? 'the step that ended it' : null,
			hold,
			id: SESSION,
			parametersJson: '{}',
			projectName: 'project',
			projectPath: h.projectDir,
			recipeId: TWO_STEPS.id,
			recipeName: TWO_STEPS.name,
			startedAt,
			status: 'running',
			totalSteps: 2,
		});
		await h.db.insert(pipelineStepResults).values({
			attemptKind: 'ordinary',
			attemptNumber: 1,
			displayOrder: 1,
			id: 'step_restart',
			runId: 'run_1',
			sequenceNumber: 1,
			sessionId: SESSION,
			startedAt,
			status: 'running',
			stepDefinitionId: 'first',
			stepName: 'first',
			stepType: 'aidd-cli',
		});
	}

	test("counts the surviving run's held ending as done and joins it", async () => {
		await withHeldPipeline(async (h) => {
			await interrupted(h, 'open');
			await h.pipelineService.resumeStaleSessions();
			const head = await holdWork(h, 1, ONE);
			await launched(h, 2);
			expect(h.runs.options[1]?.hold?.pin).toMatchObject({ head, runId: 'run_1' });
			await holdWork(h, 2, TWO);
			await ended(h, SESSION, 'completed');
			expect((await h.steps(SESSION)).map((row) => row.status)).toEqual([
				'completed',
				'completed',
			]);
		});
	}, 60_000);

	test('counts a completed run whose work was withheld as failed', async () => {
		await withHeldPipeline(async (h) => {
			await interrupted(h, 'open');
			await h.pipelineService.resumeStaleSessions();
			const outcome = { exitCode: 0, status: 'completed', worktreeMergeStatus: 'withheld' };
			await endRun(h, 'run_1', SESSION, outcome);
			await ended(h, SESSION, 'failed');
			expect(h.runs.options).toHaveLength(1);
			expect(await rowsOf(h, SESSION)).toEqual([['first', 'failed']]);
		});
	}, 60_000);

	test('refuses a step that was changed to one it can’t hold', async () => {
		await withHeldPipeline(async (h) => {
			await interrupted(h, 'open');
			const shell = coding('second', { configJson: { command: 'true' }, stepType: 'shell' });
			const steps = [coding('first'), shell];
			await h.recipeService.writeRecipe({ ...TWO_STEPS, parameters: [], steps });
			await h.pipelineService.resumeStaleSessions();
			await holdWork(h, 1, ONE);
			await ended(h, SESSION, 'completed_with_failures');
			expect((await h.session(SESSION))?.errorMessage).toContain('“second” is a shell step');
		});
	}, 60_000);

	test('ends it when the surviving run failed with its work kept', async () => {
		await withHeldPipeline(async (h) => {
			await interrupted(h, 'open');
			await h.pipelineService.resumeStaleSessions();
			await endRun(h, 'run_1', SESSION, { ...FAILED, worktreeMergeStatus: 'withheld' });
			await ended(h, SESSION, 'failed');
			expect(h.runs.options).toHaveLength(1);
			const row = (await h.steps(SESSION))[0];
			expect(row?.errorMessage).toContain("aidd land can't land it");
		});
	}, 60_000);

	test('ends it when its step was cut off at a check and work was kept', async () => {
		await withHeldPipeline(async (h) => {
			await interrupted(h, 'open');
			await endRun(h, 'run_1', SESSION, { ...FAILED, worktreeMergeStatus: 'withheld' });
			await h.db.update(pipelineStepResults).set({ failureKind: 'boundary-pending' });
			await h.pipelineService.resumeStaleSessions();
			await ended(h, SESSION, 'failed');
			expect(h.runs.options).toHaveLength(1);
			const row = (await h.steps(SESSION))[0];
			expect(row?.errorMessage).toContain("aidd land can't land it");
		});
	}, 60_000);

	test('finishes one that was already ending, and starts nothing', async () => {
		await withHeldPipeline(async (h) => {
			await interrupted(h, 'closing');
			await endRun(h, 'run_1', SESSION, FAILED);
			await h.pipelineService.resumeStaleSessions();
			await ended(h, SESSION, 'failed');
			expect(h.runs.options).toHaveLength(1);
			expect((await h.session(SESSION))?.errorMessage).toBe('the step that ended it');
			expect(await rowsOf(h, SESSION)).toEqual([['first', 'failed']]);
		});
	}, 60_000);

	describe('reaching a step that runs only when held', () => {
		const WITH_DOCS = {
			...TWO_STEPS,
			steps: [coding('first'), coding('docs', { whenHeld: 'only' })],
		};
		const docsRow = async (h: HeldPipeline) =>
			(await h.steps(SESSION)).find(({ stepName }) => stepName === 'docs');

		test('runs it in the hold the surviving run made', async () => {
			await withHeldPipeline(async (h) => {
				await interrupted(h, 'open', WITH_DOCS);
				await h.pipelineService.resumeStaleSessions();
				const head = await holdWork(h, 1, ONE);
				await launched(h, 2);
				expect(h.runs.options[1]?.hold?.pin).toMatchObject({ head, runId: 'run_1' });
			});
		}, 60_000);

		test('skips it when the surviving run held nothing', async () => {
			await withHeldPipeline(async (h) => {
				await interrupted(h, 'open', WITH_DOCS);
				await h.pipelineService.resumeStaleSessions();
				await endRun(h, 'run_1', SESSION, { exitCode: 0, status: 'completed' });
				await ended(h, SESSION, 'completed');
				expect(h.runs.options).toHaveLength(1);
				expect((await docsRow(h))?.status).toBe('skipped');
			});
		}, 60_000);

		test('fails it when a person closed the hold just before', async () => {
			await withHeldPipeline(async (h) => {
				await interrupted(h, 'open', WITH_DOCS);
				await h.pipelineService.resumeStaleSessions();
				const closed = {
					projectDir: h.projectDir,
					reason: 'enough',
					runId: 'run_1',
					sessionId: SESSION,
				};
				await holdWork(h, 1, ONE, async () => {
					expect((await closeSession(closed)).ok).toBe(true);
				});
				await ended(h, SESSION, 'completed_with_failures');
				expect(h.runs.options).toHaveLength(1);
				expect((await docsRow(h))?.status).toBe('failed');
				expect((await h.session(SESSION))?.errorMessage).toContain(
					'closed by a person: enough',
				);
			});
		}, 60_000);
	});
});
