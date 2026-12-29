import { describe, expect, test } from 'bun:test';

import {
	context,
	insertRun,
	noWorkPipeline,
	RECIPE,
	resume,
	seedSession,
	seedStepRow,
	SESSION_ID,
	stepRows,
} from './_helpers/no-work-pipeline.ts';

const PROJECT_PATH = 'd:/applications/example';
const NO_WORK = { stopReason: 'no_work', summary: 'No eligible incomplete coding features.' };

const harness = () => noWorkPipeline(PROJECT_PATH, NO_WORK);
type Harness = ReturnType<typeof harness>;

const seedRun = (h: Harness, ending = {}) => insertRun(h.db, PROJECT_PATH, 'run_1', ending);

async function statuses(h: Harness) {
	return (await stepRows(h.db)).map((row) => [row.sequenceNumber, row.status] as const);
}

const ENDED_EARLY: (readonly [number, string])[] = [
	[1, 'completed'],
	[2, 'skipped'],
	[3, 'skipped'],
	[4, 'skipped'],
];

describe('a no-work pipeline across a restart', () => {
	// The count the session list and report read, not the in-memory rows: before skipped steps had
	// their own count, a session that ended early finished green reading "1 of 4 completed".
	test('reports the skipped steps apart from the one that ran', async () => {
		const h = harness();
		try {
			await seedSession(h);

			await h.executor.executeRecipeSteps(RECIPE, context(h));

			expect(h.launched).toEqual(['coding']);
			expect(await statuses(h)).toEqual(ENDED_EARLY);
			const session = await h.report.getSession(SESSION_ID);
			expect(session?.completedTopLevelSteps).toBe(1);
			expect(session?.skippedTopLevelSteps).toBe(3);
		} finally {
			h.sqlite.close();
		}
	});

	test('finishes the skips when the restart came before any was written', async () => {
		const h = harness();
		try {
			await seedSession(h);
			await seedRun(h, NO_WORK);
			await seedStepRow(h.db, 1, 'completed', 'run_1');

			expect(await resume(h)).toEqual({ ok: true, stopped: false });

			// Nothing launched: the review, remediation and documentation stay skipped.
			expect(h.launched).toEqual([]);
			expect(await statuses(h)).toEqual(ENDED_EARLY);
		} finally {
			h.sqlite.close();
		}
	});

	test('writes only the skips a restart interrupted', async () => {
		const h = harness();
		try {
			await seedSession(h);
			await seedRun(h, NO_WORK);
			await seedStepRow(h.db, 1, 'completed', 'run_1');
			await seedStepRow(h.db, 2, 'skipped', null);

			await resume(h);

			expect(h.launched).toEqual([]);
			// One row per step: the skip written before the restart is not written again.
			expect(await statuses(h)).toEqual(ENDED_EARLY);
		} finally {
			h.sqlite.close();
		}
	});

	test('carries on as normal after a step that did its work', async () => {
		const h = harness();
		try {
			await seedSession(h);
			await seedRun(h);
			await seedStepRow(h.db, 1, 'completed', 'run_1');

			await resume(h);

			expect(h.launched).toEqual(['directive', 'directive', 'directive']);
			const session = await h.report.getSession(SESSION_ID);
			expect(session?.completedTopLevelSteps).toBe(4);
			expect(session?.skippedTopLevelSteps).toBe(0);
		} finally {
			h.sqlite.close();
		}
	});
});
