import { describe, expect, test } from 'bun:test';

import type { RunService } from '../../backend/src/services/runService.ts';

import { pipelineSessions, pipelineStepResults } from '../../backend/src/db/schema.ts';
import { RunWaiter } from '../../backend/src/services/pipeline/runWaiter.ts';
import {
	coding,
	ended,
	endRun,
	type HeldPipeline,
	holdWork,
	launched,
	pinOf,
	withHeldPipeline,
} from './_helpers/held-pipeline.ts';
import { waitFor } from './_helpers/pipeline-stop-harness.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// A run that parks (exit 77) is recorded as waiting_approval once its CLI has exited. The pipeline
// waited only for completed, failed, killed or stopped, so every parked run hung its step for six
// hours, held or not (remediation-20261218-held-session-never-passes-its-held-step).

const CONFLICT = {
	exitCode: 77,
	status: 'waiting_approval',
	stopReason: 'merge_conflict_parked',
	worktreeMergeStatus: 'conflict',
};

describe('the run waiter and a parked run', () => {
	function waiter(force: boolean, graceful: boolean) {
		const calls: string[] = [];
		const parked = { id: 'run_1', status: 'waiting_approval', stopReason: 'held_for_review' };
		const runService = {
			getRun: async () => parked,
			killRun: async () => calls.push('kill'),
			stopRun: async () => calls.push('stop'),
		} as unknown as RunService;
		const flags = (on: boolean) => new Set<string>(on ? ['pipe_1'] : []);
		const runWaiter = new RunWaiter({
			forceStopFlags: flags(force),
			runService,
			stopFlags: flags(graceful),
		});
		return { calls, parked, runWaiter };
	}

	const cases = [
		['with no stop asked', false, false],
		['when the session asked to stop', false, true],
		['when the session was force stopped', true, true],
	] as const;
	for (const [when, force, graceful] of cases) {
		test(`returns it at once ${when}, sending nothing to the ended run`, async () => {
			const { calls, parked, runWaiter } = waiter(force, graceful);
			const run: unknown = await runWaiter.waitForRun('run_1', 'pipe_1');
			expect(run).toBe(parked);
			expect(calls).toEqual([]);
		});
	}
});

const TWO_STEPS = { id: 'two_steps', name: 'Two steps' };
const ONE = { file: 'first.txt', record: 'one' };

function twoSteps(onFailure: 'continue' | 'stop') {
	// A retry the step may not use: a run that needs a person is never dispatched again.
	return {
		...TWO_STEPS,
		steps: [coding('first', { onFailure, retryCount: 1 }), coding('second')],
	};
}

describe('a session whose run parks', () => {
	test('a held session stopped while its run works stops once the run parks', async () => {
		await withHeldPipeline(async (h) => {
			const session = await h.launch(twoSteps('stop'), true);
			await launched(h, 1);
			await h.pipelineService.stopSession(session.id);
			await holdWork(h, 1, ONE);
			await ended(h, session.id, 'stopped');
			expect(h.runs.options).toHaveLength(1);
			expect((await h.steps(session.id))[0]?.status).not.toBe('running');
			expect(await pinOf(h, 'run_1')).toMatchObject({ runId: 'run_1' });
		});
	}, 60_000);

	test('a held session force stopped after its run parked stops, and the run stays parked', async () => {
		await withHeldPipeline(async (h) => {
			const session = await h.launch(twoSteps('stop'), true);
			await launched(h, 1);
			// Hold the waiter's next poll, so the force stop finds the run already parked.
			const service = h.runs.service as unknown as {
				getRun: (id: string) => Promise<unknown>;
			};
			const getRun = service.getRun;
			const poll = Promise.withResolvers<void>();
			service.getRun = async (id) => {
				await poll.promise;
				return getRun(id);
			};
			await holdWork(h, 1, ONE);
			const stopped = h.pipelineService.stopSession(session.id, { force: true });
			await waitFor(() => h.runs.calls.includes('kill:run_1'), 'the kill');
			poll.resolve();
			await stopped;
			await ended(h, session.id, 'stopped');
			expect(h.runs.options).toHaveLength(1);
			expect((await h.steps(session.id))[0]?.status).not.toBe('running');
			expect(h.runs.runs.get('run_1')?.row.status).toBe('waiting_approval');
			expect(await pinOf(h, 'run_1')).toMatchObject({ runId: 'run_1' });
		});
	}, 60_000);

	for (const onFailure of ['stop', 'continue'] as const) {
		test(`without hold, a merge-conflict park needs a person (onFailure ${onFailure})`, async () => {
			await withHeldPipeline(async (h) => {
				const session = await h.launch(twoSteps(onFailure), false);
				await launched(h, 1);
				await endRun(h, 'run_1', session.id, CONFLICT);
				const live = await afterPark(h, session.id, onFailure);
				let restarted: ParkOutcome | undefined;
				await withHeldPipeline(async (r) => {
					restarted = await restartedPark(r, onFailure);
				});
				expect(restarted).toEqual(live);
			});
		}, 60_000);
	}

	// needsPerson's only reader skips the retry and the auto-fix, so a single launch is its proof.
	test('without hold, a merge-conflict park launches no auto-fix', async () => {
		await withHeldPipeline(async (h) => {
			const recipe = { ...TWO_STEPS, steps: [coding('first', { onFailure: 'auto-fix' })] };
			const session = await h.launch(recipe, false);
			await launched(h, 1);
			await endRun(h, 'run_1', session.id, CONFLICT);
			await ended(h, session.id, 'failed');
			expect(h.runs.options).toHaveLength(1);
		});
	}, 60_000);
});

type ParkOutcome = { first: [string, null | string]; launches: number };

// Neither a retry nor an auto-fix starts; `continue` goes on to the next step, `stop` does not.
async function afterPark(
	h: HeldPipeline,
	sessionId: string,
	onFailure: 'continue' | 'stop',
): Promise<ParkOutcome> {
	if (onFailure === 'continue') {
		await launched(h, 2);
		await endRun(h, 'run_2', sessionId, { exitCode: 0, status: 'completed' });
	}
	await ended(h, sessionId, onFailure === 'stop' ? 'failed' : 'completed_with_failures');
	const first = (await h.steps(sessionId)).find((row) => row.stepName === 'first');
	expect(first?.status).toBe('failed');
	return {
		first: [first?.status ?? '', first?.errorMessage ?? null],
		launches: h.runs.options.length,
	};
}

// The same park, settled after a web restart by the in-flight step resolver.
async function restartedPark(h: HeldPipeline, onFailure: 'continue' | 'stop') {
	const recipe = twoSteps(onFailure);
	await h.recipeService.writeRecipe({ ...recipe, parameters: [] });
	await h.runs.service.launchRun(
		{ mode: 'coding', projectDir: h.projectDir },
		{ initiator: 'operator', launcher: TEST_LAUNCHER },
	);
	const startedAt = Date.now();
	const id = 'pipe_restart';
	await h.db.insert(pipelineSessions).values({
		currentStepIndex: 0,
		id,
		parametersJson: '{}',
		projectName: 'project',
		projectPath: h.projectDir,
		recipeId: recipe.id,
		recipeName: recipe.name,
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
		sessionId: id,
		startedAt,
		status: 'running',
		stepDefinitionId: 'first',
		stepName: 'first',
		stepType: 'aidd-cli',
	});
	await h.pipelineService.resumeStaleSessions();
	await waitFor(async () => (await h.session(id))?.status === 'running', 'resumed');
	await endRun(h, 'run_1', id, CONFLICT);
	return afterPark(h, id, onFailure);
}
