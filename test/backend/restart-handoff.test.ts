import { afterEach, describe, expect, test } from 'bun:test';

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
	createRestartHandoff,
	type SpawnRestartSupervisor,
} from '../../backend/src/restartHandoff.ts';
import {
	claimRestartSignal,
	isRestartId,
	type RestartRequester,
	restartSignalPath,
} from '../../backend/src/restartSignal.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

const temps: string[] = [];

afterEach(async () => {
	for (const dir of temps.splice(0)) await removeTempTree(dir);
});

/** A restart handoff over a temp checkout, its supervisor spawns and shutdowns recorded. */
async function handoff(options: { giveUpMs?: number; spawnSucceeds?: boolean } = {}) {
	const rootDir = await testTempDir('aidd-restart-handoff-');
	temps.push(rootDir);
	const logs = join(rootDir, 'logs');
	mkdirSync(logs);
	const spawned: { reason: string; requester: RestartRequester }[] = [];
	const shutdowns: string[] = [];
	const startSupervisor: SpawnRestartSupervisor = (_rootDir, reason, requester) => {
		spawned.push({ reason, requester });
		return options.spawnSucceeds ?? true;
	};
	const restart = await createRestartHandoff(rootDir, (reason) => shutdowns.push(reason), {
		giveUpMs: options.giveUpMs ?? 60_000,
		pollMs: 10,
		startId: 'start-1',
		startSupervisor,
	});
	const signal = (id: string) => writeFileSync(restartSignalPath(logs, id), `${id}\n`, 'utf8');
	return { logs, restart, shutdowns, signal, spawned };
}

describe('createRestartHandoff', () => {
	test('a restart names this backend to start:web and keeps serving', async () => {
		const { restart, shutdowns, spawned } = await handoff();
		expect(restart.requestRestart('api')).toBe(true);
		expect(spawned).toHaveLength(1);
		expect(spawned[0]?.requester.pid).toBe(process.pid);
		expect(spawned[0]?.requester.startId).toBe('start-1');
		expect(isRestartId(spawned[0]?.requester.id ?? '')).toBe(true);
		await Bun.sleep(60);
		expect(shutdowns).toEqual([]);
	});

	test('the signal for its own restart stops it, once, and is removed', async () => {
		const { logs, restart, shutdowns, signal, spawned } = await handoff();
		restart.requestRestart('api');
		const id = spawned[0]?.requester.id ?? '';
		signal(id);
		await Bun.sleep(80);
		expect(shutdowns).toEqual(['api-restart']);
		expect(existsSync(restartSignalPath(logs, id))).toBe(false);
	});

	test('a signal for another restart id stops nothing', async () => {
		const { restart, shutdowns, signal } = await handoff();
		restart.requestRestart('api');
		signal(randomUUID());
		await Bun.sleep(80);
		expect(shutdowns).toEqual([]);
	});

	test('a supervisor that failed to spawn is not waited for', async () => {
		const { restart, shutdowns, signal, spawned } = await handoff({ spawnSucceeds: false });
		expect(restart.requestRestart('api')).toBe(false);
		signal(spawned[0]?.requester.id ?? '');
		await Bun.sleep(80);
		expect(shutdowns).toEqual([]);
	});

	test('a restart that never signals is given up, so a late signal stops nothing', async () => {
		const { restart, shutdowns, signal, spawned } = await handoff({ giveUpMs: 20 });
		restart.requestRestart('api');
		await Bun.sleep(80);
		signal(spawned[0]?.requester.id ?? '');
		await Bun.sleep(80);
		expect(shutdowns).toEqual([]);
	});

	test('each restart gets its own id, and one stop ends both waits', async () => {
		const { restart, shutdowns, signal, spawned } = await handoff();
		restart.requestRestart('api');
		restart.requestRestart('settings');
		expect(spawned[0]?.requester.id).not.toBe(spawned[1]?.requester.id);
		signal(spawned[1]?.requester.id ?? '');
		signal(spawned[0]?.requester.id ?? '');
		await Bun.sleep(80);
		expect(shutdowns).toHaveLength(1);
	});

	test('a signal start:web withdrew first stops nothing', async () => {
		// The withdrawal race from start:web's side: its claim on timeout wins, so the backend
		// finds the signal gone and keeps serving.
		const { logs, restart, shutdowns, signal, spawned } = await handoff();
		restart.requestRestart('api');
		const id = spawned[0]?.requester.id ?? '';
		signal(id);
		expect(claimRestartSignal(restartSignalPath(logs, id))).toBe('claimed');
		await Bun.sleep(80);
		expect(shutdowns).toEqual([]);
	});

	test('something other than a plain file at the signal path stops nothing', async () => {
		const { logs, restart, shutdowns, spawned } = await handoff();
		restart.requestRestart('api');
		const path = restartSignalPath(logs, spawned[0]?.requester.id ?? '');
		mkdirSync(path);
		await Bun.sleep(80);
		expect(shutdowns).toEqual([]);
		expect(existsSync(path)).toBe(true);
	});
});

describe('restart signals', () => {
	test('only one side can claim a signal', async () => {
		const dir = await testTempDir('aidd-restart-signal-');
		temps.push(dir);
		const path = restartSignalPath(dir, randomUUID());
		writeFileSync(path, 'x', 'utf8');
		expect(claimRestartSignal(path)).toBe('claimed');
		expect(claimRestartSignal(path)).toBe('absent');
	});

	test('a restart id that is not a UUID never becomes a path', () => {
		expect(() => restartSignalPath('logs', '../../outside')).toThrow(/not a UUID/);
		expect(isRestartId(randomUUID())).toBe(true);
	});
});
