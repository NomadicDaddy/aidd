import { afterEach, describe, expect, test } from 'bun:test';

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import {
	AFTER_SOURCE,
	BEFORE_SOURCE,
	checkout,
	distIndex,
	editSource,
	removeCheckouts,
	start,
	writeAt,
} from '../_helpers/start-web-frontend-fixture.ts';

afterEach(removeCheckouts);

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
		const run = await start(checkout(null), 'ok');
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

	test('a fresh dist edited while the old backend stops: build after the stop, then start', async () => {
		const root = checkout(AFTER_SOURCE);
		const run = await start(root, 'ok', () => editSource(root));
		expect(run).toMatchObject({ exitCode: 0, steps: ['stop', 'dist.next', 'start'] });
		expect(run.log).toContain('rebuilt the frontend');
		expect(distIndex(root)).toBe('new bundle');
	});

	test('a fresh dist edited during the stop whose build fails: exit 1, the panel is down', async () => {
		const root = checkout(AFTER_SOURCE);
		const run = await start(root, 'fails', () => editSource(root));
		expect(run).toMatchObject({ exitCode: 1, steps: ['stop', 'dist.next'] });
		expect(run.log).toContain('the old backend has stopped, so the panel is down');
		expect(distIndex(root)).toBe('old bundle');
	});

	test('a failing build: refuse with exit 1 before the stop, naming inputs and remedy', async () => {
		const root = checkout(BEFORE_SOURCE);
		const run = await start(root, 'fails');
		expect(run).toMatchObject({ exitCode: 1, steps: ['dist.next'] });
		expect(run.log).toContain('refused: frontend build exited 1');
		expect(run.log).toContain('the running panel and frontend/dist are unchanged');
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

describe('the panel restart entry point', () => {
	test('the backend does not stop itself when it asks for a restart', async () => {
		// start:web asks it to stop once the build is ready (handOverFromRestartingBackend), so a
		// refused build leaves it serving. A shutdown scheduled here would take it down first.
		const source = await readFile(
			join(import.meta.dir, '..', '..', 'backend', 'src', 'start.ts'),
			'utf8',
		);
		const restart = source.slice(source.indexOf('requestRestart:'));
		const callback = restart.slice(0, restart.indexOf('requestShutdown:'));
		expect(callback).toContain('startRestartSupervisor(');
		expect(callback).not.toContain('shutdown(');
	});
});
