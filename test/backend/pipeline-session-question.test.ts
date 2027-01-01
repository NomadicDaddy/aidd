import { eq } from 'drizzle-orm';
import { describe, expect, test } from 'bun:test';

import type { PipelineSessionRow } from '../../backend/src/services/pipeline/types.ts';
import type { RecipeDefinition, SessionSending } from '../../backend/src/types.ts';

import { runs } from '../../backend/src/db/schema.ts';
import { sessionLook } from '../../backend/src/services/pipeline/sessionLook.ts';
import { loadSessionOutcomes } from '../../backend/src/services/pipeline/sessionOutcomes.ts';
import { REWORK_RECIPE } from '../../backend/src/services/pipeline/sessionWork.ts';
import { writeRunQuestion } from '../../shared/src/runs/run-question.ts';
import { parkedWorkNote } from '../../shared/src/runs/parked-work.ts';
import { landSessionWork } from '../../backend/src/services/pipeline/sessionLanding.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';
import {
	ASKING,
	coding,
	ended,
	endRun,
	FAILED,
	type HeldPipeline,
	heldSession,
	holdWork,
	launched,
	pinOf,
	rowOf,
	withHeldPipeline,
} from './_helpers/held-pipeline.ts';

// A run of a held session stops for a decision: its page shows the question, and only the answer goes
// back. Over real holds and a fake run service.

const ASKED = { choices: ['Keep it', 'Remove it'], question: 'What happens to the share?' };
const ANSWER = { point: 'question', text: 'Keep it', title: ASKED.question };
const POINT = { point: 'whole-work', text: 'Blue, please.', title: 'The button' };
const RECIPE: RecipeDefinition = {
	id: REWORK_RECIPE,
	name: 'rework',
	parameters: [{ name: 'points' }],
	steps: [coding('rework', { configJson: { prompt: 'Do: {points}' }, hold: true })],
};
const NEEDS = { stopReason: 'blocked_needs_user_input', summary: 'The share is undecided' };

async function send(
	h: HeldPipeline,
	session: PipelineSessionRow,
	points: (typeof ANSWER)[],
): Promise<SessionSending> {
	const request = { head: (await pinOf(h)).head, points, settled: [] };
	const sending = await h.pipelineService.sendBack(session.id, request, TEST_LAUNCHER);
	if (sending === undefined) throw new Error('no session');
	return sending;
}

async function withHeld(
	body: (h: HeldPipeline, session: PipelineSessionRow) => Promise<void>,
): Promise<void> {
	await withHeldPipeline(async (h) => {
		const session = await heldSession(h);
		await h.recipeService.writeRecipe(RECIPE);
		await body(h, session);
	});
}

async function stops(h: HeldPipeline, run: string, row: Partial<typeof runs.$inferInsert>) {
	await h.db.update(runs).set(row).where(eq(runs.id, run));
}

async function kindOf(h: HeldPipeline, session: PipelineSessionRow): Promise<string | undefined> {
	return (await loadSessionOutcomes(h.db, [session])).get(session.id)?.kind;
}

describe('a session that waits for an answer', () => {
	test('shows the run’s own question and its choices, or its reason when it left none', async () => {
		await withHeld(async (h, session) => {
			expect((await sessionLook(h.db, session))?.question).toBeNull();
			await stops(h, 'run_1', NEEDS);
			expect((await sessionLook(h.db, session))?.question).toEqual({
				choices: [],
				question: 'The share is undecided.',
			});
			await writeRunQuestion(h.projectDir, 'run_1', ASKED);
			expect((await sessionLook(h.db, session))?.question).toEqual(ASKED);
		});
	}, 60_000);

	test('takes only the answer, and goes on with it in the same copy', async () => {
		await withHeld(async (h, session) => {
			await stops(h, 'run_1', NEEDS);
			await writeRunQuestion(h.projectDir, 'run_1', ASKED);
			expect(await send(h, session, [POINT])).toMatchObject({
				detail: ASKED.question,
				refusal: 'question',
			});
			expect(h.runs.options).toHaveLength(1);

			// A point that comes along with the answer waits for the look at the finished work.
			expect((await send(h, session, [POINT, ANSWER])).refusal).toBeNull();
			await launched(h, 2);
			const prompt = h.runs.requests[1]?.prompt ?? '';
			expect(prompt).toContain('answers the question "What happens to the share?"');
			expect(prompt).not.toContain('Blue, please.');
			expect(h.runs.options[1]?.hold).toMatchObject({ pin: { runId: 'run_1' } });
			// Nobody is asked twice, although the run still says that it waits.
			expect(await kindOf(h, session)).toBe('done');
		});
	}, 60_000);

	test('doesn’t wait for a record it parked once its question is answered', async () => {
		await withHeld(async (h, session) => {
			await stops(h, 'run_1', {
				summary: `coding parked two (left for a person to decide); ${parkedWorkNote('two')}`,
			});
			// `two` is in progress, so nothing waits; parked in the project, it does.
			expect(await kindOf(h, session)).toBe('ready_for_review');
			const store = h.projectDir;
			const path = `${store}/.aidd/features/two/feature.json`;
			const two = (await Bun.file(path).json()) as object;
			await Bun.write(path, JSON.stringify({ ...two, status: 'waiting_approval' }));
			expect(await kindOf(h, session)).toBe('waits_for_decision');
			expect((await send(h, session, [ANSWER])).refusal).toBeNull();
			expect(await kindOf(h, session)).toBe('done');
		});
	}, 60_000);

	test('hands on the points a round was working on when it stopped to ask', async () => {
		await withHeld(async (h, session) => {
			const { sessionId } = await send(h, session, [POINT]);
			if (sessionId === null) throw new Error('nothing started');
			await launched(h, 2);
			await endRun(h, 'run_2', sessionId, FAILED);
			await ended(h, sessionId, 'failed');
			await stops(h, 'run_2', NEEDS);
			const round = await rowOf(h, sessionId);
			expect(await kindOf(h, round)).toBe('waits_for_decision');
			const next = await send(h, round, [ANSWER]);
			await launched(h, 3);
			expect(h.runs.requests[2]?.prompt).toContain('> Blue, please.');
			const report = await h.pipelineService.getReport(next.sessionId ?? '');
			expect(report?.round?.points.map(({ id, point }) => [id, point])).toEqual([
				['1', 'question'],
				['2', 'whole-work'],
			]);
		});
	}, 60_000);

	test('goes on from what a round had committed when it stopped to ask', async () => {
		await withHeld(async (h, session) => {
			const { sessionId } = await send(h, session, [POINT]);
			const round = { id: sessionId ?? '' };
			await launched(h, 2);
			await writeRunQuestion(h.projectDir, 'run_2', ASKED);
			const head = await holdWork(h, 2, { file: 'half.txt', record: 'two' }, undefined, true);
			await ended(h, round.id, 'failed');
			expect((await pinOf(h)).head).toBe(head);
			const asking = await rowOf(h, round.id);
			expect(await sessionLook(h.db, asking)).toMatchObject({ head, question: ASKED });
			expect((await send(h, asking, [ANSWER])).refusal).toBeNull();
			await launched(h, 3);
			expect(h.runs.options[2]?.hold).toMatchObject({ pin: { head, runId: 'run_1' } });
		});
	}, 60_000);

	test('can’t be passed over through the address of an older session', async () => {
		await withHeld(async (h, session) => {
			const { sessionId } = await send(h, session, [POINT]);
			const round = sessionId ?? '';
			await launched(h, 2);
			expect((await send(h, session, [POINT])).refusal).toBe('session-open');
			await writeRunQuestion(h.projectDir, 'run_2', ASKED);
			await endRun(h, 'run_2', round, ASKING);
			await ended(h, round, 'failed');
			const before = await pinOf(h);
			const refusal = { detail: ASKED.question, refusal: 'question' };
			for (const points of [[POINT], [ANSWER]])
				expect(await send(h, session, points)).toMatchObject(refusal);
			const landing = await landSessionWork({
				db: h.db,
				outcome: null,
				request: { destination: null, head: before.head },
				rootDir: h.projectDir,
				session,
			});
			expect(landing).toMatchObject({ ...refusal, landed: false });
			expect(await pinOf(h)).toEqual(before);
			expect(h.runs.options).toHaveLength(2);
			expect((await send(h, await rowOf(h, round), [ANSWER])).refusal).toBeNull();
		});
	}, 60_000);
});
