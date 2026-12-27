import { describe, expect, test } from 'bun:test';

import { stopChildTree, stopOwned } from '../../shared/src/lib/processStop.ts';

import { FakeMachine } from '../_helpers/fake-machine.ts';

// a-stopped-script-runs-no-further-command, on a fake Linux: every process of the task is paused
// before the first one is stopped. process-stop-script.test.ts stops real scripts.

/** This test -> script (100) -> sleep (200), and a program that isn't ours (900). */
function machineWithScript(): FakeMachine {
	const machine = new FakeMachine('linux');
	machine.start('outside', 900, 1, 5);
	machine.start('script', 100, process.pid, 10);
	machine.start('sleep', 200, 100, 11);
	return machine;
}

/** Records pauses and stops in the order they came. */
function recordOrder(machine: FakeMachine): string[] {
	const order: string[] = [];
	machine.beforePause = (name) => order.push(`pause ${name}`);
	machine.beforeStop = (name) => order.push(`stop ${name}`);
	return order;
}

describe('pausing before a stop', () => {
	test('all are paused, parents first, before the first is stopped', async () => {
		const machine = machineWithScript();
		const order = recordOrder(machine);
		const report = await stopChildTree(100, { deps: machine.deps, timeoutMs: 1000 });
		expect(order).toEqual(['pause script', 'pause sleep', 'stop sleep', 'stop script']);
		expect(report).toMatchObject({ complete: true, survivors: [] });
	});

	test('a command the script starts just before its pause is paused and stopped too', async () => {
		const machine = machineWithScript();
		const order = recordOrder(machine);
		machine.beforePause = (name) => {
			order.push(`pause ${name}`);
			if (name === 'sleep') machine.start('late', 300, 200, 20);
		};
		const report = await stopChildTree(100, { deps: machine.deps, timeoutMs: 1000 });
		expect(order.indexOf('pause late')).toBeLessThan(order.indexOf('stop late'));
		expect(order.indexOf('pause late')).toBeLessThan(order.indexOf('stop sleep'));
		expect(report.stopped.map(({ name }) => name)).toEqual(['script', 'sleep', 'late']);
		expect(report.complete).toBe(true);
	});

	test('nothing outside the task is paused', async () => {
		const machine = machineWithScript();
		const order = recordOrder(machine);
		await stopChildTree(100, { deps: machine.deps, timeoutMs: 1000 });
		expect(order.join()).not.toContain('outside');
		expect(machine.isPaused('outside')).toBe(false);
	});

	test('a process that will not stop runs on and is named as still running', async () => {
		const machine = new FakeMachine('linux');
		machine.start('script', 100, process.pid, 10);
		machine.start('stubborn', 200, 100, 11, { stoppable: false });
		const report = await stopChildTree(100, { deps: machine.deps, timeoutMs: 50 });
		expect(machine.isPaused('stubborn')).toBe(false);
		expect(report).toMatchObject({ complete: false, survivors: [200] });
	});

	test('a stop that breaks off halfway leaves nothing paused', async () => {
		const machine = machineWithScript();
		machine.beforeStop = () => {
			throw new Error('broken off');
		};
		await expect(stopChildTree(100, { deps: machine.deps, timeoutMs: 50 })).rejects.toThrow(
			'broken off',
		);
		for (const name of ['script', 'sleep']) {
			expect(machine.isRunning(name), name).toBe(true);
			expect(machine.isPaused(name), name).toBe(false);
		}
	});

	test('a pause that breaks off halfway leaves nothing paused', async () => {
		const machine = machineWithScript();
		machine.beforePause = (name) => {
			if (name === 'sleep') throw new Error('broken off');
		};
		await expect(stopChildTree(100, { deps: machine.deps, timeoutMs: 50 })).rejects.toThrow(
			'broken off',
		);
		expect(machine.isPaused('script')).toBe(false);
	});

	test('a root that is asked first is not paused while it shuts down', async () => {
		const machine = machineWithScript();
		const order = recordOrder(machine);
		const ask = { signals: ['SIGTERM'], waitMs: 50 } as const;
		const root = machine.identity('script');
		await stopOwned([root], { ask, deps: machine.deps, timeoutMs: 1000 });
		expect(order).toEqual(['stop script', 'pause sleep', 'stop sleep']);
	});
});
