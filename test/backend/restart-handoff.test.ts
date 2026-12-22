import { describe, expect, test } from 'bun:test';

import {
	createRestartHandoff,
	type SpawnRestartSupervisor,
} from '../../backend/src/restartHandoff.ts';

/** A restart handoff whose supervisor spawns and shutdowns are recorded instead of run. */
function handoff(spawnSucceeds = true) {
	const spawned: { handoffId: string; port: number; reason: string }[] = [];
	const shutdowns: string[] = [];
	const spawn: SpawnRestartSupervisor = (_rootDir, port, reason, handoffId) => {
		spawned.push({ handoffId, port, reason });
		return spawnSucceeds;
	};
	const restart = createRestartHandoff(
		'D:/aidd',
		3210,
		(reason) => shutdowns.push(reason),
		spawn,
	);
	return { restart, shutdowns, spawned };
}

describe('createRestartHandoff', () => {
	test('a restart spawns the supervisor with an id and keeps this backend serving', () => {
		const { restart, shutdowns, spawned } = handoff();
		expect(restart.requestRestart('api')).toBe(true);
		expect(spawned).toHaveLength(1);
		expect(spawned[0]?.port).toBe(3210);
		expect(spawned[0]?.handoffId.length).toBeGreaterThan(0);
		expect(shutdowns).toEqual([]);
	});

	test('the id it issued stops this backend, once', () => {
		const { restart, shutdowns, spawned } = handoff();
		restart.requestRestart('api');
		const handoffId = spawned[0]?.handoffId ?? '';
		expect(restart.completeRestartHandoff(handoffId)).toBe(true);
		expect(shutdowns).toEqual(['api-restart']);
		expect(restart.completeRestartHandoff(handoffId)).toBe(false);
		expect(shutdowns).toEqual(['api-restart']);
	});

	test('an id it never issued stops nothing', () => {
		const { restart, shutdowns } = handoff();
		restart.requestRestart('api');
		expect(restart.completeRestartHandoff('another-panels-id')).toBe(false);
		expect(shutdowns).toEqual([]);
	});

	test('a supervisor that failed to spawn leaves no id to hand over', () => {
		const { restart, shutdowns, spawned } = handoff(false);
		expect(restart.requestRestart('api')).toBe(false);
		expect(restart.completeRestartHandoff(spawned[0]?.handoffId ?? '')).toBe(false);
		expect(shutdowns).toEqual([]);
	});

	test('each restart gets its own id', () => {
		const { restart, spawned } = handoff();
		restart.requestRestart('api');
		restart.requestRestart('settings');
		expect(spawned[0]?.handoffId).not.toBe(spawned[1]?.handoffId);
	});
});
