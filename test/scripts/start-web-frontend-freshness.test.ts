import { afterEach, describe, expect, test } from 'bun:test';

import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
	defaultEvaluate,
	type FrontendBuildDeps,
	prepareFrontend,
	retainStartLine,
	runStartSteps,
	swapFrontend,
} from '../../scripts/lib/start-web/frontend-build.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// Times in epoch seconds. The public icon keeps its source's old time when the build copies it,
// as Vite's copy does on Windows, so the oldest file in a fresh dist is older than every input.
const PUBLIC_AT = 1_767_225_600; // 2026-01-01
const SOURCE_AT = 1_800_000_000;
const BEFORE_SOURCE = SOURCE_AT - 100;
const AFTER_SOURCE = SOURCE_AT + 100;
/** When the fake build writes index.html: after every input a test writes before building. */
const BUILT_AT = SOURCE_AT + 1_000;

const roots: string[] = [];

afterEach(async () => {
	for (const root of roots.splice(0)) await removeTempTree(root);
});

function writeAt(path: string, contents: string, at: number): void {
	mkdirSync(join(path, '..'), { recursive: true });
	writeFileSync(path, contents, 'utf8');
	utimesSync(path, at, at);
}

/** A checkout with source, an old public icon, and a dist whose index.html is dated `builtAt`. */
function checkout(builtAt: null | number): string {
	const root = testTempDirSync('aidd-start-web-frontend-');
	roots.push(root);
	writeAt(join(root, 'frontend', 'src', 'main.tsx'), 'export const x = 1;', SOURCE_AT);
	writeAt(join(root, 'frontend', 'public', 'favicon.ico'), 'icon', PUBLIC_AT);
	if (builtAt !== null) {
		writeAt(join(root, 'frontend', 'dist', 'index.html'), 'old bundle', builtAt);
		writeAt(join(root, 'frontend', 'dist', 'favicon.ico'), 'icon', PUBLIC_AT);
	}
	return root;
}

type BuildOutcome = 'fails' | 'no-index' | 'ok' | 'stale';

/** A build that writes `frontend/<outDir>` the way Vite does, or fails the way it's told to. */
function fakeBuild(root: string, outcome: BuildOutcome, calls: string[]): FrontendBuildDeps {
	return {
		build: async (outDirName) => {
			calls.push(outDirName);
			if (outcome === 'fails') return 1;
			const out = join(root, 'frontend', outDirName);
			writeAt(join(out, 'favicon.ico'), 'icon', PUBLIC_AT);
			if (outcome !== 'no-index') {
				const at = outcome === 'stale' ? BEFORE_SOURCE : BUILT_AT;
				writeAt(join(out, 'index.html'), 'new bundle', at);
			}
			return 0;
		},
		evaluate: defaultEvaluate,
	};
}

function distIndex(root: string): string {
	return readFileSync(join(root, 'frontend', 'dist', 'index.html'), 'utf8');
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
		const calls: string[] = [];
		expect((await prepareFrontend(root, fakeBuild(root, 'ok', calls))).kind).toBe('built');
	});

	test('a fresh dist, old public copy and all, builds nothing', async () => {
		const root = checkout(AFTER_SOURCE);
		const calls: string[] = [];
		expect(await prepareFrontend(root, fakeBuild(root, 'ok', calls))).toEqual({
			kind: 'current',
		});
		expect(calls).toEqual([]);
		expect(existsSync(join(root, 'frontend', 'dist.next'))).toBe(false);
	});

	test('the production layout, with no frontend/src, builds nothing', async () => {
		const root = checkout(BEFORE_SOURCE);
		await removeTempTree(join(root, 'frontend', 'src'));
		const calls: string[] = [];
		expect(await prepareFrontend(root, fakeBuild(root, 'ok', calls))).toEqual({
			kind: 'current',
		});
		expect(calls).toEqual([]);
	});

	test('a failing build refuses and leaves dist as it was', async () => {
		const root = checkout(BEFORE_SOURCE);
		const prepared = await prepareFrontend(root, fakeBuild(root, 'fails', []));
		expect(prepared).toMatchObject({ kind: 'refused' });
		if (prepared.kind === 'refused') expect(prepared.line).toContain('exited 1');
		expect(distIndex(root)).toBe('old bundle');
	});

	test('a build that exits 0 with no index.html refuses and keeps dist.next to inspect', async () => {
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
		await prepareFrontend(root, fakeBuild(root, 'ok', []));
		expect(await swapFrontend(root, defaultEvaluate)).toEqual({ kind: 'swapped', line: null });
		expect(distIndex(root)).toBe('new bundle');
		expect(existsSync(join(root, 'frontend', 'dist.old'))).toBe(false);
		expect(existsSync(join(root, 'frontend', 'dist.next'))).toBe(false);
	});

	test('swaps in where there was no dist before', async () => {
		const root = checkout(null);
		await prepareFrontend(root, fakeBuild(root, 'ok', []));
		expect((await swapFrontend(root, defaultEvaluate)).kind).toBe('swapped');
		expect(distIndex(root)).toBe('new bundle');
	});

	test('a dist.next that cannot be moved in puts the previous dist back', async () => {
		const root = checkout(BEFORE_SOURCE);
		const swap = await swapFrontend(root, defaultEvaluate);
		expect(swap).toMatchObject({ kind: 'failed' });
		if (swap.kind === 'failed') expect(swap.line).toContain('previous dist is back in place');
		expect(distIndex(root)).toBe('old bundle');
	});

	test('an input edited during the restart refuses, keeping the new dist', async () => {
		const root = checkout(BEFORE_SOURCE);
		await prepareFrontend(root, fakeBuild(root, 'ok', []));
		writeAt(join(root, 'frontend', 'src', 'main.tsx'), 'export const x = 2;', BUILT_AT + 50);
		const swap = await swapFrontend(root, defaultEvaluate);
		expect(swap).toMatchObject({ kind: 'failed' });
		if (swap.kind === 'failed') expect(swap.line).toContain('the panel is down');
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

/** Drives the whole start step with the stop and the spawn recorded instead of run. */
async function start(root: string, outcome: BuildOutcome) {
	const logs = join(root, 'logs');
	mkdirSync(logs, { recursive: true });
	const steps: string[] = [];
	const exitCode = await runStartSteps(root, logs, {
		...fakeBuild(root, outcome, steps),
		start: async () => {
			steps.push('start');
			return 0;
		},
		stopOld: async () => {
			steps.push('stop');
			return true;
		},
	});
	const log = join(logs, 'start-web.log');
	return { exitCode, log: existsSync(log) ? readFileSync(log, 'utf8') : '', steps };
}

describe('runStartSteps', () => {
	test('a stale dist after a frontend/src change: build, stop, swap, start', async () => {
		const root = checkout(BEFORE_SOURCE);
		const run = await start(root, 'ok');
		expect(run).toMatchObject({ exitCode: 0, steps: ['dist.next', 'stop', 'start'] });
		expect(run.log).toContain('rebuilt the frontend');
		expect(run.log).toContain('frontend/src/main.tsx');
		expect(distIndex(root)).toBe('new bundle');
	});

	test('a stale dist after a shared/src-only change: build and start', async () => {
		const root = checkout(AFTER_SOURCE);
		writeAt(join(root, 'shared', 'src', 'contract.ts'), 'export {};', AFTER_SOURCE + 50);
		const run = await start(root, 'ok');
		expect(run).toMatchObject({ exitCode: 0, steps: ['dist.next', 'stop', 'start'] });
		expect(run.log).toContain('shared/src/contract.ts');
	});

	test('a missing dist: build and start', async () => {
		const root = checkout(null);
		const run = await start(root, 'ok');
		expect(run).toMatchObject({ exitCode: 0, steps: ['dist.next', 'stop', 'start'] });
		expect(run.log).toContain('has no index.html');
	});

	test('a fresh dist: start alone, and nothing retained', async () => {
		const run = await start(checkout(AFTER_SOURCE), 'ok');
		expect(run).toEqual({ exitCode: 0, log: '', steps: ['stop', 'start'] });
	});

	test('the source-free production layout: start alone, and nothing retained', async () => {
		const root = checkout(BEFORE_SOURCE);
		await removeTempTree(join(root, 'frontend', 'src'));
		expect(await start(root, 'ok')).toEqual({ exitCode: 0, log: '', steps: ['stop', 'start'] });
	});

	test('a failing build: refuse with exit 1 before the stop, naming inputs and remedy', async () => {
		const root = checkout(BEFORE_SOURCE);
		const run = await start(root, 'fails');
		expect(run).toMatchObject({ exitCode: 1, steps: ['dist.next'] });
		expect(run.log).toContain('refused: frontend build exited 1');
		expect(run.log).toContain('frontend/src/main.tsx');
		expect(run.log).toContain('bun run build:frontend');
		expect(run.log).toContain('logs/frontend-build.log');
		expect(distIndex(root)).toBe('old bundle');
	});

	test('a build that exits 0 but is still stale: refuse with exit 1 before the stop', async () => {
		const root = checkout(BEFORE_SOURCE - 50);
		const run = await start(root, 'stale');
		expect(run).toMatchObject({ exitCode: 1, steps: ['dist.next'] });
		expect(run.log).toContain('refused: frontend build exited 0 but is not usable');
		expect(distIndex(root)).toBe('old bundle');
	});
});
