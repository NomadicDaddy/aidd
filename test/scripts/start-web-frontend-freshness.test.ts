import { afterEach, describe, expect, test } from 'bun:test';

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
	defaultChangedSince,
	prepareFrontend,
	retainStartLine,
	swapFrontend,
} from '../../scripts/lib/start-web/frontend-build.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import {
	AFTER_SOURCE,
	BEFORE_SOURCE,
	checkout,
	distIndex,
	editSource,
	fakeBuild,
	PUBLIC_AT,
	removeCheckouts,
	writeAt,
} from '../_helpers/start-web-frontend-fixture.ts';

afterEach(removeCheckouts);

/** Builds the checkout's dist.next and returns when that build began. */
async function built(root: string): Promise<number> {
	const prepared = await prepareFrontend(root, fakeBuild(root, 'ok', []));
	if (prepared.kind !== 'built') throw new Error(`expected a build, got ${prepared.kind}`);
	return prepared.builtFrom;
}

describe('prepareFrontend', () => {
	test('a source newer than the dist builds into dist.next, leaving dist alone', async () => {
		const root = checkout(BEFORE_SOURCE);
		const calls: string[] = [];
		const prepared = await prepareFrontend(root, fakeBuild(root, 'ok', calls));
		expect(prepared.kind).toBe('built');
		expect(calls).toEqual(['dist.next']);
		expect(distIndex(root)).toBe('old bundle');
	});

	test('a change under shared/src alone builds', async () => {
		const root = checkout(AFTER_SOURCE);
		writeAt(join(root, 'shared', 'src', 'contract.ts'), 'export {};', AFTER_SOURCE + 50);
		const calls: string[] = [];
		expect((await prepareFrontend(root, fakeBuild(root, 'ok', calls))).kind).toBe('built');
		expect(calls).toEqual(['dist.next']);
	});

	test('a missing dist builds', async () => {
		const root = checkout(null);
		expect((await prepareFrontend(root, fakeBuild(root, 'ok', []))).kind).toBe('built');
	});

	test('a fresh dist, old public copy and all, builds nothing', async () => {
		const root = checkout(AFTER_SOURCE);
		const calls: string[] = [];
		const prepared = await prepareFrontend(root, fakeBuild(root, 'ok', calls));
		expect(prepared).toEqual({ kind: 'current' });
		expect(calls).toEqual([]);
		expect(existsSync(join(root, 'frontend', 'dist.next'))).toBe(false);
	});

	test('the production layout, with no frontend/src, builds nothing', async () => {
		const root = checkout(BEFORE_SOURCE);
		await removeTempTree(join(root, 'frontend', 'src'));
		const calls: string[] = [];
		const prepared = await prepareFrontend(root, fakeBuild(root, 'ok', calls));
		expect(prepared).toEqual({ kind: 'current' });
		expect(calls).toEqual([]);
	});

	test('a failing build refuses and leaves dist as it was', async () => {
		const root = checkout(BEFORE_SOURCE);
		const prepared = await prepareFrontend(root, fakeBuild(root, 'fails', []));
		expect(prepared).toMatchObject({ kind: 'refused' });
		if (prepared.kind === 'refused') expect(prepared.line).toContain('exited 1');
		expect(distIndex(root)).toBe('old bundle');
	});

	test('a build that exits 0 with no index.html refuses and keeps dist.next', async () => {
		const root = checkout(BEFORE_SOURCE);
		const prepared = await prepareFrontend(root, fakeBuild(root, 'no-index', []));
		expect(prepared).toMatchObject({ kind: 'refused' });
		if (prepared.kind === 'refused') expect(prepared.line).toContain('has no index.html');
		expect(distIndex(root)).toBe('old bundle');
		expect(existsSync(join(root, 'frontend', 'dist.next', 'favicon.ico'))).toBe(true);
	});

	test('a build that exits 0 but is still older than its inputs refuses', async () => {
		const root = checkout(BEFORE_SOURCE - 50);
		const prepared = await prepareFrontend(root, fakeBuild(root, 'stale', []));
		expect(prepared).toMatchObject({ kind: 'refused' });
		if (prepared.kind === 'refused') expect(prepared.line).toContain('frontend/src/main.tsx');
		expect(distIndex(root)).toBe('old bundle');
	});

	test('an input edited while the build runs, before index.html, builds again', async () => {
		// The edit is older than the index.html the build writes, so only the build's start time
		// shows it; the dist.next check by index.html alone reads fresh.
		const root = checkout(BEFORE_SOURCE);
		const calls: string[] = [];
		const prepared = await prepareFrontend(root, fakeBuild(root, 'ok', calls, 1));
		expect(prepared.kind).toBe('built');
		expect(calls).toEqual(['dist.next', 'dist.next']);
	});

	test('an input edited during every build refuses, naming it', async () => {
		const root = checkout(BEFORE_SOURCE);
		const calls: string[] = [];
		const prepared = await prepareFrontend(root, fakeBuild(root, 'ok', calls, 2));
		expect(prepared).toMatchObject({ kind: 'refused' });
		if (prepared.kind === 'refused') {
			expect(prepared.line).toContain('inputs changed during each of 2 builds');
			expect(prepared.line).toContain('frontend/src/main.tsx');
		}
		expect(calls).toHaveLength(2);
		expect(distIndex(root)).toBe('old bundle');
	});

	test('a dist.next left by an earlier start is cleared before the build', async () => {
		const root = checkout(BEFORE_SOURCE);
		writeAt(join(root, 'frontend', 'dist.next', 'leftover.js'), 'old', PUBLIC_AT);
		await prepareFrontend(root, fakeBuild(root, 'ok', []));
		expect(existsSync(join(root, 'frontend', 'dist.next', 'leftover.js'))).toBe(false);
	});
});

describe('swapFrontend', () => {
	test('puts the built dist in place and removes the old one', async () => {
		const root = checkout(BEFORE_SOURCE);
		const builtFrom = await built(root);
		const swap = await swapFrontend(root, defaultChangedSince, builtFrom);
		expect(swap).toEqual({ kind: 'swapped', line: null });
		expect(distIndex(root)).toBe('new bundle');
		expect(existsSync(join(root, 'frontend', 'dist.old'))).toBe(false);
		expect(existsSync(join(root, 'frontend', 'dist.next'))).toBe(false);
	});

	test('swaps in where there was no dist before', async () => {
		const root = checkout(null);
		const builtFrom = await built(root);
		expect((await swapFrontend(root, defaultChangedSince, builtFrom)).kind).toBe('swapped');
		expect(distIndex(root)).toBe('new bundle');
	});

	test('a dist.next that cannot be moved in puts the previous dist back', async () => {
		const root = checkout(BEFORE_SOURCE);
		const swap = await swapFrontend(root, defaultChangedSince, Date.now());
		expect(swap).toMatchObject({ kind: 'failed' });
		if (swap.kind === 'failed') expect(swap.line).toContain('previous dist is back in place');
		expect(distIndex(root)).toBe('old bundle');
	});

	test('an input edited since the build began refuses, keeping the new dist', async () => {
		const root = checkout(BEFORE_SOURCE);
		const builtFrom = await built(root);
		await editSource(root);
		const swap = await swapFrontend(root, defaultChangedSince, builtFrom);
		expect(swap).toMatchObject({ kind: 'failed' });
		if (swap.kind === 'failed') {
			expect(swap.line).toContain('frontend/src/main.tsx');
			expect(swap.line).toContain('the panel is down');
		}
		expect(distIndex(root)).toBe('new bundle');
	});
});

describe('retainStartLine', () => {
	test('appends one dated line per call to logs/start-web.log', () => {
		const root = checkout(null);
		const logs = join(root, 'logs');
		mkdirSync(logs);
		retainStartLine(logs, 'first');
		retainStartLine(logs, 'second');
		const lines = readFileSync(join(logs, 'start-web.log'), 'utf8').trimEnd().split('\n');
		expect(lines).toHaveLength(2);
		expect(lines[1]).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z second$/);
	});
});
