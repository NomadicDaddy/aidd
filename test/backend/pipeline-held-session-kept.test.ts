import { describe, expect, test } from 'bun:test';

import { land } from '../cli/_helpers/publishing-fixture.ts';
import { commitFile } from '../cli/_helpers/held-run-fixture.ts';
import { record, recordPath, startStep } from '../cli/_helpers/held-session-fixture.ts';
import { dieAt, put } from '../cli/_helpers/publishing-fixture.ts';
import {
	coding,
	ended,
	endRun,
	FAILED,
	holdWork,
	landFixture,
	landLine,
	launched,
	metrics,
	pinOf,
	withHeldPipeline,
} from './_helpers/held-pipeline.ts';

// A run that ends with work its session couldn't hold, and one whose publication was cut short
// (worktree-hold-launch-and-recipe-steps criterion 4).

const TWO_STEPS = {
	id: 'two_steps',
	name: 'Two steps',
	steps: [coding('first'), coding('second')],
};
const ONE = { file: 'first.txt', record: 'one' };
const UNHELD = ['blocked', 'conflict', 'refused', 'withheld'];

describe('a completed run whose work was not held', () => {
	test.each(UNHELD)(
		'fails its step when its work is %s',
		async (worktreeMergeStatus) => {
			await withHeldPipeline(async (h) => {
				const session = await h.launch(TWO_STEPS, true);
				await launched(h, 1);
				await endRun(h, 'run_1', session.id, {
					exitCode: 0,
					status: 'completed',
					worktreeMergeStatus,
				});
				await ended(h, session.id, 'failed');
				expect(h.runs.options).toHaveLength(1);
				const [row] = await h.steps(session.id);
				expect(row?.status).toBe('failed');
				expect(row?.errorMessage).toContain(
					`could not hold all it left (${worktreeMergeStatus})`,
				);
				expect(row?.errorMessage).toContain("aidd land can't land it");
			});
		},
		60_000,
	);

	test('is still done in a session that does not hold', async () => {
		await withHeldPipeline(async (h) => {
			const session = await h.launch({ ...TWO_STEPS, steps: [coding('first')] });
			await launched(h, 1);
			const outcome = { exitCode: 0, status: 'completed', worktreeMergeStatus: 'conflict' };
			await endRun(h, 'run_1', session.id, outcome);
			await ended(h, session.id, 'completed');
		});
	}, 60_000);

	test('ends the session when it was an auto-fix', async () => {
		await withHeldPipeline(async (h) => {
			const steps = [coding('first', { onFailure: 'auto-fix', retryCount: 1 })];
			const session = await h.launch({ ...TWO_STEPS, steps }, true);
			await launched(h, 1);
			await endRun(h, 'run_1', session.id, FAILED);
			await launched(h, 2);
			const outcome = { exitCode: 0, status: 'completed', worktreeMergeStatus: 'withheld' };
			await endRun(h, 'run_2', session.id, outcome);
			await ended(h, session.id, 'failed');
			expect(h.runs.options).toHaveLength(2);
			const fix = (await h.steps(session.id)).find((row) => row.attemptKind === 'auto-fix');
			expect(fix?.status).toBe('failed');
			expect(fix?.errorMessage).toContain('could not hold all it left (withheld)');
		});
	}, 60_000);
});

describe('a joined step whose publication was cut short', () => {
	test.each(['journal', 'file'] as const)(
		'at the %s leaves its work held, and no advice to drop it',
		async (at) => {
			await withHeldPipeline(async (h) => {
				const session = await h.launch(TWO_STEPS, true);
				await launched(h, 1);
				await holdWork(h, 1, ONE);
				await launched(h, 2);
				const request = { holdRunId: 'run_1', holdSession: session.id };
				const step = await startStep(h.projectDir, 'run_2', request);
				const { dir } = step.worktree;
				const head = await commitFile(dir, 'second.txt', 'second\n');
				await put(dir, recordPath('two'), record('two', 'completed'));
				const result = await step.finish(0, { seam: dieAt(at) });
				expect(result.mergeStatus).toBe('withheld');
				const outcome = { ...FAILED, worktreeMergeStatus: 'withheld' };
				await endRun(h, 'run_2', session.id, outcome);
				await ended(h, session.id, 'completed_with_failures');

				const { errorMessage, hold } = (await h.session(session.id))!;
				const pin = await pinOf(h);
				expect(errorMessage).toContain(`held on ${pin.branch} at ${head}`);
				expect(errorMessage).toContain('was cut short');
				expect(errorMessage).toContain(landLine(h));
				expect(errorMessage).not.toContain('reset');
				expect((await metrics(h, session.id)).held).toMatchObject({ head });
				// Ending the session finished the publication, so both steps land.
				expect(hold).toBe('closed');
				expect(pin.head).toBe(head);
				await land(landFixture(h, pin), head);
			});
		},
		60_000,
	);
});
