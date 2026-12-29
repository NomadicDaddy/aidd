import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { pipelineSessions, runs } from '../../backend/src/db/schema.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { noWorkPipeline, type NoWorkPipeline, seedSession } from './_helpers/no-work-pipeline.ts';

const DAY = 86_400_000;
const PARKED =
	'coding parked add-login (needs a key); 0 incomplete feature(s) remain; parked_work: add-login was parked, not completed';

async function writeRecord(h: NoWorkPipeline, status: string): Promise<void> {
	const dir = join(h.projectPath, '.aidd', 'features', 'add-login');
	await mkdir(dir, { recursive: true });
	const record = { id: 'add-login', passes: status === 'completed', status, title: 'Add login' };
	await writeFile(join(dir, 'feature.json'), JSON.stringify(record));
}

// A session of one run that ended this long ago.
async function ended(
	h: NoWorkPipeline,
	id: string,
	ago: number,
	run: Partial<typeof runs.$inferInsert> = {},
	status = 'completed',
): Promise<void> {
	const startedAt = Date.now() - ago;
	await seedSession(h, { completedAt: startedAt + 1, id, startedAt, status });
	await h.db.insert(runs).values({
		backend: 'claude-code',
		id: `run_${id}`,
		mode: 'coding',
		pipelineSessionId: id,
		projectName: 'example',
		projectPath: h.projectPath,
		source: 'web',
		startedAt,
		status: 'completed',
		stopReason: 'completed',
		summary: 'Did it.',
		...run,
	});
}

async function withPipeline(use: (h: NoWorkPipeline) => Promise<void>): Promise<void> {
	const h = noWorkPipeline(await testTempDir('aidd-waiting-sessions-'), {});
	try {
		await use(h);
	} finally {
		h.sqlite.close();
		await removeTempTree(h.projectPath);
	}
}

const waitingIds = async (h: NoWorkPipeline) =>
	(await h.report.listWaitingSessions()).map(({ id }) => id);

describe('the sessions that wait for somebody', () => {
	test('are all listed, also when a whole page of newer ones has finished', async () => {
		await withPipeline(async (h) => {
			await writeRecord(h, 'waiting_approval');
			await ended(h, 'parked', 90 * DAY, { summary: PARKED });
			await ended(h, 'held', 80 * DAY, {
				worktreeBranch: 'aidd/run-1',
				worktreeMergeStatus: 'held',
			});
			for (let at = 1; at <= 60; at++) await ended(h, `new_${at}`, at * 1000);

			const page = await h.report.listSessions();
			expect(page.nextCursor).not.toBeNull();
			expect(page.items.map(({ id }) => id)).not.toContain('parked');
			expect(await waitingIds(h)).toEqual(['held', 'parked']);
			expect((await h.db.select().from(pipelineSessions)).length).toBe(62);
		});
	});

	test('leave the list once the record no longer waits', async () => {
		await withPipeline(async (h) => {
			await writeRecord(h, 'blocked');
			await ended(h, 'parked', DAY, { summary: PARKED });
			expect(await waitingIds(h)).toEqual(['parked']);
			await writeRecord(h, 'completed');
			expect(await waitingIds(h)).toEqual([]);
		});
	});

	test('include one that stopped to ask, for fourteen days', async () => {
		const asked = { stopReason: 'blocked_needs_user_input', summary: 'Which key?' };
		await withPipeline(async (h) => {
			await ended(h, 'lately', 13 * DAY, asked);
			await ended(h, 'long_ago', 15 * DAY, asked);
			expect(await waitingIds(h)).toEqual(['lately']);
		});
	});

	test('drop an old question when the record parked beside it is settled, not before', async () => {
		await withPipeline(async (h) => {
			await writeRecord(h, 'waiting_approval');
			await ended(h, 'both', 30 * DAY, {
				stopReason: 'blocked_needs_user_input',
				summary: PARKED,
			});
			expect(await waitingIds(h)).toEqual(['both']);
			await writeRecord(h, 'backlog');
			expect(await waitingIds(h)).toEqual([]);
			// Its own page still says that it asked: nothing shows that it was answered.
			expect((await h.report.getSession('both'))?.outcome?.kind).toBe('waits_for_decision');
		});
	});

	test('leave out one that still runs, was stopped or failed by itself', async () => {
		const held = { worktreeBranch: 'aidd/run-1', worktreeMergeStatus: 'held' };
		await withPipeline(async (h) => {
			for (const status of ['running', 'stopping', 'stopped', 'failed'])
				await ended(h, status, DAY, held, status);
			expect(await waitingIds(h)).toEqual([]);
		});
	});
});
