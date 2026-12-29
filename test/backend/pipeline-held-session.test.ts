import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runs } from '../../backend/src/db/schema.ts';
import { closeSession } from '../../cli/src/orchestrator/land/land-session.ts';
import { acquireCheckoutLease } from '../../shared/src/metadata/checkout-leases.ts';
import { git } from '../cli/_helpers/held-run-fixture.ts';
import { readRecord } from '../cli/_helpers/held-session-fixture.ts';
import { land } from '../cli/_helpers/publishing-fixture.ts';
import type { SessionOutcome } from '../../shared/src/pipeline/sessionOutcomeLabels.ts';
import {
	coding,
	ended,
	endRun,
	FAILED,
	type HeldPipeline,
	holdWork,
	landFixture,
	landLine,
	launched,
	metrics,
	pinOf,
	withHeldPipeline,
} from './_helpers/held-pipeline.ts';

// A session launched to hold keeps every step's work on one branch
// (worktree-hold-launch-and-recipe-steps). The steps' work, pins and landing here are real.

const TWO_STEPS = {
	id: 'two_steps',
	name: 'Two steps',
	steps: [coding('first'), coding('second')],
};
const ONE = { file: 'first.txt', record: 'one' };
const TWO = { file: 'second.txt', record: 'two' };

const mainHead = (h: HeldPipeline) => git(h.projectDir, ['rev-parse', 'main']);

async function rowsOf(h: HeldPipeline, sessionId: string) {
	return (await h.steps(sessionId)).map((row) => [row.stepName, row.status]);
}

describe('a session that holds its work', () => {
	test('puts both steps on one branch, leaves main alone, and lands as one', async () => {
		await withHeldPipeline(async (h) => {
			const before = await mainHead(h);
			const session = await h.launch(TWO_STEPS, true);
			await launched(h, 1);
			expect(h.runs.options[0]?.hold).toEqual({ sessionId: session.id });
			const first = await holdWork(h, 1, ONE);

			await launched(h, 2);
			expect(h.runs.options[1]?.hold).toMatchObject({
				pin: { head: first, runId: 'run_1' },
				sessionId: session.id,
			});
			const second = await holdWork(h, 2, TWO);
			await ended(h, session.id, 'completed');

			expect(await rowsOf(h, session.id)).toEqual([
				['first', 'completed'],
				['second', 'completed'],
			]);
			expect(await mainHead(h)).toBe(before);
			const pin = await pinOf(h);
			expect(pin.head).toBe(second);
			expect(await git(h.projectDir, ['rev-parse', `${second}~1`])).toBe(first);
			expect((await metrics(h, session.id)).held).toEqual({
				branch: pin.branch,
				head: second,
				mergeStatus: 'held',
				runId: 'run_1',
				worktree: pin.dir,
			});
			const waiting: SessionOutcome = {
				kind: 'ready_for_review',
				parkedRecords: [],
				reason: 'Built, and kept apart until somebody has looked at it.',
			};
			expect(await metrics(h, session.id)).toMatchObject({
				outcome: waiting.kind,
				outcomeReason: waiting.reason,
			});
			for (const log of ['001.log', '002.log'])
				expect(existsSync(join(h.projectDir, '.aidd/iterations', log))).toBe(true);

			// The session has ended, so the pin is closed and one landing takes both steps.
			expect(pin.session).toBeUndefined();
			expect((await h.session(session.id))?.hold).toBe('closed');
			const report = () => h.pipelineService.getReport(session.id);
			expect((await report())?.held).toEqual({
				branch: pin.branch,
				command: landLine(h),
			});
			expect((await report())?.session.outcome).toEqual(waiting);
			await land(landFixture(h, pin), second);
			expect(await report()).not.toHaveProperty('held');
			// The outcome is worked out from what stands now: nothing waits once the work has landed.
			expect((await report())?.session.outcome?.kind).toBe('done');
			expect(await mainHead(h)).toBe(second);
			// Both records wait for a person, and name the head the session ended at.
			for (const id of ['one', 'two'])
				expect(await readRecord(h.projectDir, id)).toMatchObject({
					blockingContext: { held: { head: second, runId: 'run_1' } },
					status: 'blocked',
				});
		});
	}, 60_000);

	test('names both when it holds work and a run parked its record', async () => {
		await withHeldPipeline(async (h) => {
			const session = await h.launch(TWO_STEPS, true);
			await launched(h, 1);
			await holdWork(h, 1, ONE);
			await launched(h, 2);
			const parked = join(h.projectDir, '.aidd/features/two/feature.json');
			const record = JSON.parse(await readFile(parked, 'utf8')) as object;
			await writeFile(parked, JSON.stringify({ ...record, status: 'waiting_approval' }));
			const summary =
				'coding parked two (live verification blocked); 0 incomplete feature(s) remain; parked_work: two was parked, not completed';
			await h.db.update(runs).set({ summary }).where(eq(runs.id, 'run_2'));
			await endRun(h, 'run_2', session.id, {
				exitCode: 0,
				status: 'completed',
				worktreeMergeStatus: 'noop',
			});
			await ended(h, session.id, 'completed');
			expect(await metrics(h, session.id)).toMatchObject({
				outcome: 'waits_for_decision',
				outcomeReason:
					'two is parked: live verification blocked; the rest is built, and kept apart until somebody has looked at it.',
				parkedRecords: ['two'],
			});
		});
	}, 60_000);

	test('starts the hold at the first step that has something to keep', async () => {
		await withHeldPipeline(async (h) => {
			const session = await h.launch(TWO_STEPS, true);
			await launched(h, 1);
			await endRun(h, 'run_1', session.id, { exitCode: 0, status: 'completed' });
			await launched(h, 2);
			expect(h.runs.options[1]?.hold).toEqual({ sessionId: session.id });
			await holdWork(h, 2, ONE);
			await ended(h, session.id, 'completed');
			expect((await pinOf(h, 'run_2')).session).toBeUndefined();
		});
	}, 60_000);

	// Later steps may still add to the hold, so the skip points to the session report, which gives
	// the land command once the session has ended, and offers none itself.
	test('leaves out a step marked for it, and says to run it once the session is landed', async () => {
		const steps = [coding('first'), coding('tidy', { whenHeld: 'skip' })];
		await withHeldPipeline(async (h) => {
			const session = await h.launch({ ...TWO_STEPS, steps }, true);
			await launched(h, 1);
			await holdWork(h, 1, ONE);
			await ended(h, session.id, 'completed');
			const skipped = (await h.steps(session.id)).find((row) => row.stepName === 'tidy');
			expect(skipped?.status).toBe('skipped');
			const reason = skipped?.outputSummary ?? skipped?.errorMessage ?? '';
			expect(reason).toContain(
				'its work is landed, run "tidy". The session report gives the land command.',
			);
			expect(reason).not.toContain('aidd land');
			expect(h.runs.options).toHaveLength(1);
		});
	}, 60_000);

	test('changes nothing for a session that was not asked to hold', async () => {
		const steps = [coding('first'), coding('tidy', { whenHeld: 'skip' })];
		await withHeldPipeline(async (h) => {
			const session = await h.launch({ ...TWO_STEPS, steps });
			for (const nth of [1, 2]) {
				await launched(h, nth);
				expect(h.runs.options[nth - 1]?.hold).toBeUndefined();
				await endRun(h, `run_${nth}`, session.id, { exitCode: 0, status: 'completed' });
			}
			await ended(h, session.id, 'completed');
			expect((await h.session(session.id))?.hold).toBeNull();
			expect((await metrics(h, session.id)).held).toBeUndefined();
		});
	}, 60_000);

	test('still treats a held ending as stopped for review outside a held session', async () => {
		await withHeldPipeline(async (h) => {
			const session = await h.launch(TWO_STEPS);
			await launched(h, 1);
			await endRun(h, 'run_1', session.id, {
				exitCode: 77,
				status: 'failed',
				stopReason: 'held_for_review',
				worktreeMergeStatus: 'held',
			});
			await ended(h, session.id, 'failed');
			expect(h.runs.options).toHaveLength(1);
		});
	}, 60_000);
});

describe('a failed step of a session that holds', () => {
	const failing = {
		...TWO_STEPS,
		steps: [
			coding('first'),
			coding('second', { onFailure: 'continue', retryCount: 2 }),
			coding('third'),
		],
	};

	test('ends it once something is held, whatever the step allows', async () => {
		await withHeldPipeline(async (h) => {
			const session = await h.launch(failing, true);
			await launched(h, 1);
			const head = await holdWork(h, 1, ONE);
			await launched(h, 2);
			await endRun(h, 'run_2', session.id, FAILED);
			await ended(h, session.id, 'completed_with_failures');

			expect(h.runs.options).toHaveLength(2);
			expect(await rowsOf(h, session.id)).toEqual([
				['first', 'completed'],
				['second', 'failed'],
			]);
			const pin = await pinOf(h);
			expect(pin).toMatchObject({ head });
			expect(existsSync(pin.dir)).toBe(true);
			const { errorMessage, hold } = (await h.session(session.id))!;
			expect(hold).toBe('closed');
			expect(errorMessage).toContain(`held on ${pin.branch} at ${head}`);
			expect(errorMessage).toContain(`${landLine(h)} lands it`);
			await land(landFixture(h, pin), head);
			expect(await mainHead(h)).toBe(head);
		});
	}, 60_000);

	test('says what the failed step left past the held commit', async () => {
		await withHeldPipeline(async (h) => {
			const session = await h.launch(TWO_STEPS, true);
			await launched(h, 1);
			const head = await holdWork(h, 1, ONE);
			await launched(h, 2);
			const { dir } = await pinOf(h);
			await Bun.write(join(dir, 'half.txt'), 'half\n');
			await endRun(h, 'run_2', session.id, FAILED);
			await ended(h, session.id, 'completed_with_failures');
			expect((await h.session(session.id))?.errorMessage).toContain(
				'The failed step left uncommitted changes',
			);
			expect((await pinOf(h)).head).toBe(head);
		});
	}, 60_000);

	test('keeps its retries while nothing is held yet', async () => {
		await withHeldPipeline(async (h) => {
			const steps = [coding('first', { retryCount: 1 })];
			const session = await h.launch({ ...TWO_STEPS, steps }, true);
			await launched(h, 1);
			await endRun(h, 'run_1', session.id, FAILED);
			await launched(h, 2);
			expect(h.runs.options[1]?.hold).toEqual({ sessionId: session.id });
			await endRun(h, 'run_2', session.id, FAILED);
			await ended(h, session.id, 'failed');
			expect((await h.session(session.id))?.hold).toBe('closed');
		});
	}, 60_000);

	test('is not retried when its own work was kept without a hold', async () => {
		await withHeldPipeline(async (h) => {
			const steps = [
				coding('first', { onFailure: 'continue', retryCount: 2 }),
				coding('next'),
			];
			const session = await h.launch({ ...TWO_STEPS, steps }, true);
			await launched(h, 1);
			await endRun(h, 'run_1', session.id, { ...FAILED, worktreeMergeStatus: 'withheld' });
			await ended(h, session.id, 'failed');
			expect(h.runs.options).toHaveLength(1);
			expect((await h.session(session.id))?.errorMessage).toContain(
				"aidd land can't land it",
			);
		});
	}, 60_000);
});

describe('a hold that is closed or busy', () => {
	test('a person closing it ends the session at the next step', async () => {
		await withHeldPipeline(async (h) => {
			const session = await h.launch(TWO_STEPS, true);
			await launched(h, 1);
			const { projectDir } = h;
			const closed = { projectDir, reason: 'enough', runId: 'run_1', sessionId: session.id };
			await holdWork(h, 1, ONE, async () => {
				expect((await closeSession(closed)).ok).toBe(true);
			});
			await ended(h, session.id, 'completed_with_failures');
			expect((await h.session(session.id))?.errorMessage).toContain(
				'was closed by a person: enough',
			);
			expect(h.runs.options).toHaveLength(1);
		});
	}, 60_000);

	test('stays closing while another run has the checkout, and closes on the next sweep', async () => {
		await withHeldPipeline(async (h) => {
			const session = await h.launch({ ...TWO_STEPS, steps: [coding('first')] }, true);
			await launched(h, 1);
			await holdWork(h, 1, ONE);
			// Taken before the waiting step has seen its run end, so the close finds it taken.
			const lease = await acquireCheckoutLease({
				executionDir: h.projectDir,
				pid: process.pid,
				runId: 'someone-else',
			});
			expect(lease.acquired).toBe(true);
			const live = async () => (await h.session(session.id))!;
			while ((await live()).status === 'running') await Bun.sleep(25);
			await h.runs.service.closeEndedSessionHolds();
			expect(await live()).toMatchObject({ hold: 'closing', status: 'completed' });
			expect((await pinOf(h)).session).toBe(session.id);

			if (lease.acquired) await lease.release();
			await h.runs.service.closeEndedSessionHolds();
			expect((await live()).hold).toBe('closed');
			expect((await pinOf(h)).session).toBeUndefined();
		});
	}, 60_000);
});
