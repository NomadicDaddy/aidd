import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';

import { DiaryReconciler, RECONCILE_TTL_MS } from '../../backend/src/services/diary/reconciler.ts';

// The reconciler's failure path (Morticia #99022): a scan that throws is one folder diagnostic for
// its project, keeps the TTL, and never stops the other projects from being reconciled.

afterEach(() => {
	setSystemTime();
});

// 'broken' is listed second, so the folder row coming first is the reconciler's ordering.
const projects = [
	{ name: 'fine', path: 'd:/roots/fine' },
	{ name: 'broken', path: 'd:/roots/broken' },
];

function countingScan(calls: Record<string, number>) {
	return async (projectPath: string) => {
		calls[projectPath] = (calls[projectPath] ?? 0) + 1;
		if (projectPath.endsWith('broken')) throw new Error('EACCES: permission denied, scandir');
		return [{ error: 'bad frontmatter', path: `${projectPath}/.aidd/diary/2026/06/12.md` }];
	};
}

describe('DiaryReconciler', () => {
	test('a throwing scan is a folder row, listed first, and the other projects still reconcile', async () => {
		const calls: Record<string, number> = {};
		const reconciler = new DiaryReconciler(countingScan(calls));

		await reconciler.all(async () => projects);

		expect(reconciler.skipped()).toEqual([
			{
				kind: 'folder',
				path: '.aidd/diary/',
				project: 'broken',
				reason: expect.stringContaining('EACCES'),
			},
			{
				kind: 'file',
				path: '.aidd/diary/2026/06/12.md',
				project: 'fine',
				reason: 'bad frontmatter',
			},
		]);
		expect(calls).toEqual({ 'd:/roots/broken': 1, 'd:/roots/fine': 1 });
	});

	test('a failed scan is not retried inside the TTL, and is after it', async () => {
		const calls: Record<string, number> = {};
		const reconciler = new DiaryReconciler(countingScan(calls));
		const start = Date.now();
		setSystemTime(start);

		await reconciler.project('d:/roots/broken', 'broken');
		await reconciler.project('d:/roots/broken', 'broken');
		expect(calls['d:/roots/broken']).toBe(1);

		setSystemTime(start + RECONCILE_TTL_MS + 1);
		await reconciler.project('d:/roots/broken', 'broken');
		expect(calls['d:/roots/broken']).toBe(2);
	});

	test('a project scan finishing after a removal does not bring it back to the all-projects view', async () => {
		const reconciler = new DiaryReconciler(countingScan({}));
		await reconciler.all(async () => projects);

		await reconciler.all(async () => projects.filter(({ name }) => name === 'fine'));
		setSystemTime(Date.now() + RECONCILE_TTL_MS + 1);
		await reconciler.project('d:/roots/broken', 'broken');

		expect(reconciler.skipped().map(({ project }) => project)).toEqual(['fine']);
		expect(reconciler.skipped('d:/roots/broken')).toHaveLength(1);
	});

	// Roger 3bb9e208 (3.11.15): a project's snapshot and its reconciledAt stay together, so its own
	// Diary tab keeps its diagnostic inside the TTL after an all-projects pass that left it out.
	test('a project tab keeps its diagnostic inside the TTL after a fleet pass that omits it', async () => {
		const calls: Record<string, number> = {};
		const reconciler = new DiaryReconciler(countingScan(calls));
		setSystemTime(Date.now());
		await reconciler.project('d:/roots/fine', 'fine');

		await reconciler.all(async () => projects.filter(({ name }) => name === 'broken'));
		expect(reconciler.skipped().map(({ project }) => project)).toEqual(['broken']);

		await reconciler.project('d:/roots/fine', 'fine');
		expect(reconciler.skipped('d:/roots/fine')).toHaveLength(1);
		expect(calls['d:/roots/fine']).toBe(1);
	});

	test('a project that rejoins the listing inside the TTL shows again without a rescan', async () => {
		const calls: Record<string, number> = {};
		const reconciler = new DiaryReconciler(countingScan(calls));
		const start = Date.now();
		setSystemTime(start);
		await reconciler.all(async () => projects);
		// After the TTL the omitting pass really scans, which is where a prune would drop 'fine'.
		setSystemTime(start + RECONCILE_TTL_MS + 1);
		await reconciler.all(async () => projects.filter(({ name }) => name === 'broken'));
		expect(reconciler.skipped().map(({ project }) => project)).toEqual(['broken']);
		const scansBeforeRejoin = { ...calls };

		await reconciler.all(async () => projects);

		expect(
			reconciler
				.skipped()
				.map(({ project }) => project)
				.sort(),
		).toEqual(['broken', 'fine']);
		expect(calls).toEqual(scansBeforeRejoin);
	});
});
