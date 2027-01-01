import { eq } from 'drizzle-orm';
import { describe, expect, test } from 'bun:test';

import type {
	LaunchPipelineInput,
	PipelineSessionRow,
} from '../../backend/src/services/pipeline/types.ts';
import type {
	PipelineSessionReport,
	RecipeDefinition,
	SessionSending,
} from '../../backend/src/types.ts';

import { pipelineSessions, runs } from '../../backend/src/db/schema.ts';
import { NOT_PREPARED } from '../../backend/src/services/pipeline/claimedSession.ts';
import { sendSessionBack } from '../../backend/src/services/pipeline/sessionSendBack.ts';
import { REWORK_RECIPE } from '../../backend/src/services/pipeline/sessionWork.ts';
import { record, recordPath } from '../cli/_helpers/held-session-fixture.ts';
import { put } from '../cli/_helpers/publishing-fixture.ts';
import { markRunAnswered, writeRunQuestion } from '../../shared/src/runs/run-question.ts';
import { parkedWorkNote } from '../../shared/src/runs/parked-work.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';
import {
	ASKING,
	coding,
	ended,
	endRun,
	FAILED,
	type HeldPipeline,
	holdWork,
	launched,
	rowOf,
	withHeldPipeline,
} from './_helpers/held-pipeline.ts';

// A run asks before it has built anything, so no hold ties the sessions together: the question, its
// answer and the session that goes on with it.

const ASKED = { choices: ['A sound', 'The title'], question: 'What happens at 0:00?' };
const ANSWER = { point: 'question', text: 'The title', title: ASKED.question };
const RECIPE: RecipeDefinition = {
	id: REWORK_RECIPE,
	name: 'rework',
	parameters: [{ name: 'points' }],
	steps: [coding('rework', { configJson: { prompt: 'Do: {points}' }, hold: true })],
};
const PARKED = {
	status: 'completed' as const,
	summary: `coding parked one (left for a person to decide); ${parkedWorkNote('one')}`,
};

const answer = (
	h: HeldPipeline,
	{ id }: Pick<PipelineSessionRow, 'id'>,
	points = [ANSWER],
): Promise<SessionSending | undefined> =>
	h.pipelineService.sendBack(id, { head: null, points, settled: [] }, TEST_LAUNCHER);

const report = (
	h: HeldPipeline,
	{ id }: Pick<PipelineSessionRow, 'id'>,
): Promise<PipelineSessionReport | undefined> => h.pipelineService.getReport(id);

/** Claim a session for an answer for real, with a preparation of the test's own. */
function launchAnswer(
	h: HeldPipeline,
	beforeStart: (id: string) => Promise<void>,
): Promise<unknown> {
	return h.pipelineService.launchRecipe({
		beforeStart,
		hold: true,
		initiator: 'operator',
		launcher: TEST_LAUNCHER,
		parameters: { points: 'An answer' },
		projectDir: h.projectDir,
		recipeId: REWORK_RECIPE,
	});
}

async function park(h: HeldPipeline): Promise<void> {
	await put(h.projectDir, recordPath('one'), record('one', 'waiting_approval'));
}

/** A session whose only run parked the record `one` with a question, and held nothing. */
async function withAsked(
	body: (h: HeldPipeline, session: PipelineSessionRow) => Promise<void>,
): Promise<void> {
	await withHeldPipeline(async (h) => {
		await h.recipeService.writeRecipe(RECIPE);
		const first = { id: 'coding', name: 'coding', steps: [coding('first')] };
		const { id } = await h.launch(first, true);
		await launched(h, 1);
		await park(h);
		await writeRunQuestion(h.projectDir, 'run_1', ASKED);
		await endRun(h, 'run_1', id, { exitCode: 0, status: 'completed' });
		await h.db.update(runs).set(PARKED).where(eq(runs.id, 'run_1'));
		await ended(h, id, 'completed');
		await body(h, await rowOf(h, id));
	});
}

describe('a question without held work', () => {
	test('stands in the session’s report, with its task', async () => {
		await withAsked(async (h, session) => {
			expect(await h.pipelineService.getLook(session.id)).toBeNull();
			expect((await report(h, session))?.asked).toEqual({
				answeredBy: null,
				question: ASKED,
				tasks: ['one'],
			});
		});
	}, 60_000);

	test('is gone once the task was decided another way', async () => {
		await withAsked(async (h, session) => {
			await put(h.projectDir, recordPath('one'), record('one', 'backlog'));
			expect((await report(h, session))?.asked).toBeUndefined();
			await expect(answer(h, session)).rejects.toThrow('no work to send back');
		});
	}, 60_000);

	test('goes to one new session, which is told the task, and the older page leads there', async () => {
		await withAsked(async (h, session) => {
			expect(await answer(h, session, [{ ...ANSWER, point: 'whole-work' }])).toMatchObject({
				refusal: 'question',
			});
			const sent = await Promise.all([answer(h, session), answer(h, session)]);
			const [started, ...others] = sent.filter((one) => one?.refusal === null);
			expect(others).toEqual([]);
			expect(sent.find((one) => one?.refusal !== null)).toMatchObject({
				refusal: 'session-open',
			});
			await launched(h, 2);
			expect(h.runs.requests[1]?.prompt).toContain('> The title');
			expect(h.runs.requests[1]?.prompt).toContain('The question came up at: `one`.');
			const next = started?.sessionId ?? '';
			expect((await report(h, session))?.asked).toMatchObject({
				answeredBy: next,
				question: null,
			});
			expect((await report(h, { id: next }))?.round).toMatchObject({
				points: [{ ...ANSWER, id: '1' }],
				title: 'one',
			});
			expect(await answer(h, session)).toMatchObject({ refusal: 'session-open' });
		});
	}, 60_000);

	test('leads to the new session even when the panel stops right after starting it', async () => {
		await withAsked(async (h, session) => {
			const request = { head: null, points: [ANSWER], settled: [] };
			const started = 'pipe_started';
			await h.db.insert(pipelineSessions).values({ ...session, id: started });
			const launch = {
				launchRecipe: async ({ beforeStart }: LaunchPipelineInput): Promise<never> => {
					await beforeStart?.(started);
					throw new Error('the panel stopped');
				},
			};
			const sending = sendSessionBack({
				db: h.db,
				launch,
				launcher: TEST_LAUNCHER,
				request,
				session,
			});
			await expect(sending).rejects.toThrow('the panel stopped');
			expect((await report(h, session))?.asked?.answeredBy).toBe(started);
			expect(await answer(h, session)).toMatchObject({ refusal: 'session-open' });
			expect(h.runs.requests).toHaveLength(1);
		});
	}, 60_000);

	test('stays open when the new session could only be prepared in part', async () => {
		await withAsked(async (h, session) => {
			const starting = launchAnswer(h, async (id) => {
				await markRunAnswered(h.projectDir, 'run_1', id);
				throw new Error('the disk is full');
			});
			await expect(starting).rejects.toThrow('the disk is full');
			expect(await h.db.select().from(pipelineSessions)).toHaveLength(1);
			const shown = await report(h, session);
			expect(shown?.session.outcome?.kind).toBe('waits_for_decision');
			expect(shown?.asked?.question).toEqual(ASKED);
			expect(await answer(h, session)).toMatchObject({ refusal: null });
			await launched(h, 2);
		});
	}, 60_000);

	test('is asked again when the panel stopped before the new session was prepared', async () => {
		await withAsked(async (h, session) => {
			const prepared = Promise.withResolvers<string>();
			void launchAnswer(h, async (id) => {
				// The last thing written before the row is cleared.
				await markRunAnswered(h.projectDir, 'run_1', id);
				prepared.resolve(id);
				return new Promise(() => undefined);
			});
			const unprepared = await prepared.promise;
			await h.pipelineService.resumeStaleSessions();
			expect(await rowOf(h, unprepared)).toMatchObject({
				errorMessage: NOT_PREPARED,
				status: 'failed',
			});
			expect(h.runs.requests).toHaveLength(1);
			expect((await report(h, session))?.asked?.question).toEqual(ASKED);
			expect(await answer(h, session)).toMatchObject({ refusal: null });
			await launched(h, 2);
		});
	}, 60_000);

	test('comes again when its run built nothing', async () => {
		await withAsked(async (h, session) => {
			const { sessionId } = (await answer(h, session)) ?? {};
			const second = { id: sessionId ?? '' };
			await launched(h, 2);
			await endRun(h, 'run_2', second.id, FAILED);
			await ended(h, second.id, 'failed');
			expect((await report(h, second))?.asked).toEqual({
				answeredBy: null,
				question: ASKED,
				tasks: ['one'],
			});
			const third = (await answer(h, second, [{ ...ANSWER, text: 'A sound' }]))?.sessionId;
			await launched(h, 3);
			expect(h.runs.requests[2]?.prompt).toContain('> A sound');
			expect(h.runs.requests[2]?.prompt).not.toContain('> The title');
			for (const older of [session, second])
				expect((await report(h, older))?.asked?.answeredBy).toBe(third ?? 'none');
		});
	}, 60_000);

	test('asks what the next run wants to know, for the same task', async () => {
		await withAsked(async (h, session) => {
			const second = { id: (await answer(h, session))?.sessionId ?? '' };
			await launched(h, 2);
			const question = { choices: ['Long', 'Short'], question: 'How long is the title?' };
			await writeRunQuestion(h.projectDir, 'run_2', question);
			await endRun(h, 'run_2', second.id, ASKING);
			await ended(h, second.id, 'failed');
			expect((await report(h, second))?.asked).toEqual({
				answeredBy: null,
				question,
				tasks: ['one'],
			});
			const short = { point: 'question', text: 'Short', title: question.question };
			const third = (await answer(h, second, [short]))?.sessionId ?? '';
			await launched(h, 3);
			for (const told of ['> Short', '> The title', 'The question came up at: `one`.'])
				expect(h.runs.requests[2]?.prompt).toContain(told);
			expect((await report(h, second))?.asked?.answeredBy).toBe(third);
			// It fails without a word of its own, so the last question stands there again.
			await endRun(h, 'run_3', third, FAILED);
			await ended(h, third, 'failed');
			expect((await report(h, { id: third }))?.asked).toMatchObject({
				question,
				tasks: ['one'],
			});
		});
	}, 60_000);

	test('keeps the answer when the next run commits and asks again', async () => {
		await withAsked(async (h, session) => {
			const second = (await answer(h, session))?.sessionId ?? '';
			await launched(h, 2);
			const question = { choices: [], question: 'How long is the title?' };
			await writeRunQuestion(h.projectDir, 'run_2', question);
			const head = await holdWork(h, 2, { file: 'two.txt', record: 'two' }, undefined, true);
			await ended(h, second, 'failed');
			expect(await h.pipelineService.getLook(second)).toMatchObject({ head, question });
			const points = [{ point: 'question', text: 'Short', title: question.question }];
			const request = { head, points, settled: [] };
			const sent = await h.pipelineService.sendBack(second, request, TEST_LAUNCHER);
			expect(sent?.refusal).toBeNull();
			await launched(h, 3);
			expect(h.runs.requests[2]?.prompt).toContain('> The title');
			expect(h.runs.options[2]?.hold).toMatchObject({ pin: { head, runId: 'run_2' } });
		});
	}, 60_000);

	test('gives way to the work that the answer led to', async () => {
		await withAsked(async (h, session) => {
			const next = { id: (await answer(h, session))?.sessionId ?? '' };
			await launched(h, 2);
			await holdWork(h, 2, { file: 'two.txt', record: 'two' });
			await ended(h, next.id, 'completed');
			const after = await report(h, next);
			expect(after?.asked).toBeUndefined();
			expect(after?.round?.points).toHaveLength(1);
			expect(await h.pipelineService.getLook(next.id)).toMatchObject({ question: null });
			expect(await answer(h, next)).toMatchObject({ refusal: 'work-moved' });
		});
	}, 60_000);
});
