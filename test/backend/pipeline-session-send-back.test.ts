import { sql } from 'drizzle-orm';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'bun:test';

import type { PipelineSessionRow } from '../../backend/src/services/pipeline/types.ts';
import type { RecipeDefinition, SessionSending } from '../../backend/src/types.ts';

import { loadHeldTasks } from '../../backend/src/services/pipeline/heldTasks.ts';
import { sessionLook } from '../../backend/src/services/pipeline/sessionLook.ts';
import { loadSessionOutcomes } from '../../backend/src/services/pipeline/sessionOutcomes.ts';
import { REWORK_RECIPE } from '../../backend/src/services/pipeline/sessionWork.ts';
import { readSentRound } from '../../shared/src/runs/sent-points-file.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';
import {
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

// "Send back" on a session's page, over real holds and a fake run service.

const POINT = { point: 'whole-work', text: 'Make it {application} blue.', title: 'The button' };
// One step, so a test ends the round itself. The shipped recipe has its own test below.
const RECIPE: RecipeDefinition = {
	id: REWORK_RECIPE,
	name: 'rework',
	parameters: [{ name: 'points' }],
	steps: [coding('rework', { configJson: { prompt: 'Do: {points}' }, hold: true })],
};

async function press(
	h: HeldPipeline,
	session: PipelineSessionRow,
	head?: string,
): Promise<SessionSending> {
	const request = {
		head: head ?? (await pinOf(h)).head,
		points: [POINT],
		settled: ['other-tasks'],
	};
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

function startedId({ sessionId }: SessionSending): string {
	if (sessionId === null) throw new Error('nothing started');
	return sessionId;
}

async function waitingFor(h: HeldPipeline, ids: string[]): Promise<string[]> {
	const rows = await Promise.all(ids.map((id) => rowOf(h, id)));
	return [...(await loadHeldTasks(h.db, rows)).keys()];
}

describe('sending points back', () => {
	test('goes on in the same copy with the words of the person, and the newest round speaks for it', async () => {
		await withHeld(async (h, session) => {
			const before = await pinOf(h);
			const id = startedId(await press(h, session));
			await launched(h, 2);
			expect(h.runs.requests[1]?.prompt).toContain('> Make it {application} blue.');
			expect(h.runs.options[1]?.hold).toMatchObject({
				pin: { runId: 'run_1' },
				sessionId: id,
			});
			const sent = await readSentRound(h.projectDir, { heldRun: 'run_1', session: id });
			expect(sent).toMatchObject({ head: before.head, points: [{ ...POINT, id: '1' }] });

			const head = await holdWork(h, 2, { file: 'second.txt', record: 'two' });
			await ended(h, id, 'completed');
			const pin = await pinOf(h);
			expect(pin).toMatchObject({ base: before.base, dir: before.dir, head });
			expect(pin.session).toBeUndefined();

			const next = await rowOf(h, id);
			const report = await h.pipelineService.getReport(id);
			expect(report?.round).toEqual({
				points: [{ ...POINT, id: '1' }],
				settled: ['other-tasks'],
				title: 'one',
			});
			expect(report?.held?.branch).toBe(pin.branch);
			const older = await h.pipelineService.getReport(session.id);
			expect([older?.round, older?.held]).toEqual([undefined, undefined]);
			expect(await sessionLook(h.db, session)).toMatchObject({ continuedBy: id, head });
			expect(await sessionLook(h.db, next)).toMatchObject({ continuedBy: null, head });
			expect(await waitingFor(h, [session.id, id])).toEqual([id]);
			const outcomes = await loadSessionOutcomes(h.db, [await rowOf(h, session.id), next]);
			expect(outcomes.get(session.id)?.kind).toBe('done');
			expect(outcomes.get(id)?.kind).toBe('ready_for_review');
		});
	}, 60_000);

	test('starts nothing on another version than the one shown', async () => {
		await withHeld(async (h, session) => {
			const before = await pinOf(h);
			expect(await press(h, session, before.base)).toMatchObject({
				refusal: 'work-moved',
				sessionId: null,
			});
			expect(h.runs.options).toHaveLength(1);
			expect(await pinOf(h)).toEqual(before);
			// The session that was refused left no trace, so nothing blocks the next try.
			expect((await press(h, session)).refusal).toBeNull();
		});
	}, 60_000);

	test('starts one round when it is pressed twice', async () => {
		await withHeld(async (h, session) => {
			const both = await Promise.all([press(h, session), press(h, session)]);
			expect(both.map(({ refusal }) => refusal).sort()).toEqual([null, 'session-open']);
			await launched(h, 2);
			expect((await pinOf(h)).rounds).toHaveLength(1);
		});
	}, 60_000);

	test('keeps the work and can be sent again when the round failed', async () => {
		await withHeld(async (h, session) => {
			const { head } = await pinOf(h);
			const id = startedId(await press(h, session));
			await launched(h, 2);
			await endRun(h, 'run_2', id, FAILED);
			await ended(h, id, 'failed');
			expect(await pinOf(h)).toMatchObject({ head });
			const failed = await rowOf(h, id);
			expect(await sessionLook(h.db, failed)).toMatchObject({ head });
			expect(await waitingFor(h, [session.id, id])).toEqual([id]);
			expect((await press(h, failed)).refusal).toBeNull();
		});
	}, 60_000);

	test('leaves a session whose start could not be recorded to the next restart', async () => {
		await withHeld(async (h, session) => {
			await h.db.run(sql`CREATE TRIGGER stuck BEFORE UPDATE ON pipeline_sessions
				WHEN OLD.error_message IS NOT NULL AND NEW.error_message IS NULL
				BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`);
			await expect(press(h, session)).rejects.toThrow();
			await h.db.run(sql`DROP TRIGGER stuck`);
			const open = (await pinOf(h)).session ?? '';
			expect(await rowOf(h, open)).toMatchObject({ status: 'queued' });
			await h.pipelineService.resumeStaleSessions();
			await ended(h, open, 'failed');
			expect((await pinOf(h)).session).toBeUndefined();
			expect(h.runs.options).toHaveLength(1);
			expect((await press(h, await rowOf(h, open))).refusal).toBeNull();
		});
	}, 60_000);

	test('refuses more text than a command line can carry', async () => {
		await withHeld(async (h, session) => {
			const points = [{ ...POINT, text: 'x'.repeat(12_001) }];
			const request = { head: (await pinOf(h)).head, points, settled: [] };
			const sending = h.pipelineService.sendBack(session.id, request, TEST_LAUNCHER);
			await expect(sending).rejects.toThrow('too long');
			expect(h.runs.options).toHaveLength(1);
		});
	}, 60_000);

	test('refuses unsaved files in the copy and names them', async () => {
		await withHeld(async (h, session) => {
			await writeFile(join((await pinOf(h)).dir, 'stray.txt'), 'x\n');
			expect(await press(h, session)).toEqual({
				detail: 'stray.txt',
				refusal: 'unsaved',
				sessionId: null,
			});
		});
	}, 60_000);
});

test('the shipped recipe can hold, and asks for the points', async () => {
	await withHeldPipeline(async (h) => {
		const session = await heldSession(h);
		const root = resolve(import.meta.dir, '../..');
		const shipped = await Bun.file(join(root, 'recipes', `${REWORK_RECIPE}.json`)).json();
		await h.recipeService.writeRecipe({ ...(shipped as RecipeDefinition), id: REWORK_RECIPE });
		for (const skill of ['spirit', 'document-changes', 'look-list']) {
			const to = join(h.projectDir, '..', 'root', 'skills', skill);
			await mkdir(to, { recursive: true });
			const text = await Bun.file(join(root, 'skills', skill, 'SKILL.md')).text();
			await writeFile(join(to, 'SKILL.md'), text);
		}
		const launch = { initiator: 'operator', launcher: TEST_LAUNCHER } as const;
		const bare = { ...launch, projectDir: h.projectDir, recipeId: REWORK_RECIPE };
		expect(h.pipelineService.launchRecipe(bare)).rejects.toThrow('parameter: points');
		expect((await press(h, session)).refusal).toBeNull();
		await launched(h, 2);
		expect(h.runs.requests[1]?.prompt).toContain('- `1` at "The button":');
	});
}, 60_000);
