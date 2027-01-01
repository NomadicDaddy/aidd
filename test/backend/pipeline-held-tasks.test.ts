import { eq } from 'drizzle-orm';
import { describe, expect, test } from 'bun:test';

import { pipelineSessions } from '../../backend/src/db/schema.ts';
import { loadHeldTasks } from '../../backend/src/services/pipeline/heldTasks.ts';
import { loadWaitingSessions } from '../../backend/src/services/pipeline/waitingSessions.ts';
import { appendLanding } from '../../shared/src/runs/held-runs.ts';
import { aidd } from '../cli/_helpers/publishing-fixture.ts';
import { heldSession, pinOf, rowOf, withHeldPipeline } from './_helpers/held-pipeline.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// What the lists of sessions say of held work.

describe('the task whose work a session holds', () => {
	test('names the session until the work lands, also when the run stopped halfway', async () => {
		await withHeldPipeline(async (h) => {
			const { id } = await heldSession(h);
			const waiting = async () => (await loadWaitingSessions(h.db, Date.now())).length;
			const titles = async () => [...(await loadHeldTasks(h.db, [await rowOf(h, id)]))];
			expect(await titles()).toEqual([[id, { branch: expect.any(String), title: 'one' }]]);

			await h.db
				.update(pipelineSessions)
				.set({ status: 'stopped' })
				.where(eq(pipelineSessions.id, id));
			expect(await titles()).toEqual([[id, { branch: expect.any(String), title: 'one' }]]);
			expect(await waiting()).toBe(1);

			await h.db
				.update(pipelineSessions)
				.set({ status: 'running' })
				.where(eq(pipelineSessions.id, id));
			expect(await titles()).toEqual([]);
			await h.db
				.update(pipelineSessions)
				.set({ status: 'completed' })
				.where(eq(pipelineSessions.id, id));

			// The record is gone, so nothing can name the work, but it still waits.
			await removeTempTree(aidd(h.projectDir, 'features/one'));
			expect(await titles()).toEqual([[id, { branch: expect.any(String), title: null }]]);

			const pin = await pinOf(h);
			await appendLanding(h.projectDir, {
				at: new Date().toISOString(),
				head: pin.head,
				pin,
				previousTip: pin.base,
				ref: 'refs/heads/main',
				runId: pin.runId,
			});
			expect(await titles()).toEqual([]);
		});
	}, 60_000);
});
