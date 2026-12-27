import { describe, expect, test } from 'bun:test';

import {
	holdChild,
	identifySince,
	openProcess,
	type StopOutcome,
} from '../../shared/src/lib/processHold.ts';
import { stopChildTree, stopOwned, systemStopDeps } from '../../shared/src/lib/processStop.ts';

import { FakeMachine } from '../_helpers/fake-machine.ts';

// Nothing here touches a real process: the machine is a fake, and the preload refuses real stops.

const SELF = process.pid;
const platforms = ['win32', 'linux'] as const;

/** This test -> shell (100) -> server (200) -> worker (300), and a program that isn't ours (900). */
function machineWithTree(platform: 'linux' | 'win32'): FakeMachine {
	const machine = new FakeMachine(platform);
	machine.start('outside', 900, 1, 5);
	machine.start('shell', 100, SELF, 10);
	machine.start('server', 200, 100, 11);
	machine.start('worker', 300, 200, 12);
	return machine;
}

describe.each(platforms)('stopChildTree on %s', (platform) => {
	// Windows: parents first, so none sees its child end. Linux: all are paused by then.
	const inOrder = <T>(...items: T[]): T[] =>
		platform === 'win32' ? items : [...items].reverse();

	test('stops the whole tree and says it is complete', async () => {
		const machine = machineWithTree(platform);
		const report = await stopChildTree(100, { deps: machine.deps, timeoutMs: 50 });
		expect(machine.stopped).toEqual(inOrder('shell', 'server', 'worker'));
		expect(machine.isRunning('outside')).toBe(true);
		expect(report).toMatchObject({
			complete: true,
			rootSeen: true,
			survivors: [],
			tableRead: true,
		});
	});

	test('stops nothing when the number is not a child of this process', async () => {
		const machine = machineWithTree(platform);
		const report = await stopChildTree(900, { deps: machine.deps, timeoutMs: 50 });
		expect(machine.stopped).toEqual([]);
		expect(report).toMatchObject({ complete: false, rootSeen: false });
	});

	test('stops nothing for a process that has already ended, whatever still names it', async () => {
		const machine = new FakeMachine(platform);
		// Two older programs still name number 100 as their parent, from a much earlier process.
		machine.start('outside', 900, 100, 5);
		machine.start('outside-child', 904, 900, 6);
		const report = await stopChildTree(100, { deps: machine.deps, timeoutMs: 50 });
		expect(machine.stopped).toEqual([]);
		expect(report).toMatchObject({ complete: false, rootSeen: false, survivors: [] });
	});

	test('names a process that will not stop', async () => {
		const machine = new FakeMachine(platform);
		machine.start('shell', 100, SELF, 10);
		machine.start('stubborn', 200, 100, 11, { stoppable: false });
		const report = await stopChildTree(100, { deps: machine.deps, timeoutMs: 50 });
		expect(report).toMatchObject({ complete: false, rootSeen: true, survivors: [200] });
		expect(machine.log.map(({ outcome }) => outcome)).toEqual(
			inOrder<StopOutcome>('stopped', 'refused'),
		);
	});

	test('stops only the root, unconfirmed, when the list cannot be read', async () => {
		const machine = machineWithTree(platform);
		machine.listFails = true;
		const report = await stopChildTree(100, { deps: machine.deps, timeoutMs: 50 });
		expect(machine.stopped).toEqual(['shell']);
		expect(report).toMatchObject({ complete: false, rootSeen: true, tableRead: false });
	});

	test('leaves an unlisted start time alone, even under a process that is ours', async () => {
		const machine = machineWithTree(platform);
		machine.start('unproven', 400, 200, 20, { readable: false });
		machine.start('under-unproven', 401, 400, 21);
		await stopChildTree(100, { deps: machine.deps, timeoutMs: 50 });
		expect(machine.stopped).toEqual(inOrder('shell', 'server', 'worker'));
		expect(machine.isRunning('unproven')).toBe(true);
		expect(machine.isRunning('under-unproven')).toBe(true);
	});

	test('is not complete when the time runs out right after a new find', async () => {
		const machine = machineWithTree(platform);
		const report = await stopChildTree(100, { deps: machine.deps, timeoutMs: 0 });
		expect(machine.stopped).toEqual(inOrder('shell', 'server', 'worker'));
		expect(report).toMatchObject({ complete: false, rootSeen: true, tableRead: true });
	});
});

describe('stopOwned', () => {
	test('leaves a number alone once it belongs to another process', async () => {
		const machine = new FakeMachine();
		machine.start('ours', 100, SELF, 10);
		const recorded = machine.identity('ours');
		machine.exit('ours');
		machine.start('outside', 100, 1, 50);
		machine.start('outside-child', 101, 100, 51);
		const report = await stopOwned([recorded], { deps: machine.deps, timeoutMs: 50 });
		expect(machine.stopped).toEqual([]);
		expect(report).toMatchObject({ rootSeen: false, survivors: [] });
	});

	test('on Linux, a number reused just before the signal is reported and left alone', async () => {
		const machine = new FakeMachine('linux');
		machine.start('ours', 100, SELF, 10);
		machine.beforeStop = () => {
			machine.beforeStop = undefined;
			machine.exit('ours');
			machine.start('outside', 100, 1, 50);
		};
		const report = await stopChildTree(100, { deps: machine.deps, timeoutMs: 50 });
		expect(machine.isRunning('outside')).toBe(true);
		expect(machine.log.map(({ outcome }) => outcome)).toEqual(['changed']);
		expect(report.survivors).toEqual([]);
	});

	test('on Windows, finds a child started between the reading and the stop', async () => {
		const machine = new FakeMachine();
		machine.start('shell', 100, SELF, 10);
		machine.beforeStop = (name) => {
			if (name === 'shell') machine.start('late', 200, 100, 20);
		};
		await stopChildTree(100, { deps: machine.deps, timeoutMs: 50 });
		expect(machine.stopped).toEqual(['shell', 'late']);
	});

	test('on Windows, reads again for a late child listed without a start time', async () => {
		const machine = new FakeMachine();
		machine.start('shell', 100, SELF, 10);
		machine.beforeStop = (name) => {
			if (name === 'shell') machine.start('late', 200, 100, 20, { untimedReadings: 2 });
		};
		const report = await stopChildTree(100, { deps: machine.deps, timeoutMs: 1000 });
		expect(machine.stopped).toEqual(['shell', 'late']);
		expect(report).toMatchObject({ complete: true, survivors: [] });
	});

	test('on Windows, is not complete while a child never gets a start time', async () => {
		const machine = new FakeMachine();
		machine.start('shell', 100, SELF, 10);
		machine.start('unproven', 200, 100, 20, { readable: false });
		machine.start('outside', 904, 900, 21, { readable: false });
		const report = await stopChildTree(100, { deps: machine.deps, timeoutMs: 50 });
		expect(machine.stopped).toEqual(['shell']);
		expect(machine.isRunning('unproven')).toBe(true);
		expect(report).toMatchObject({ complete: false, rootSeen: true, tableRead: true });
	});

	test('a program without a start time elsewhere does not hold it up', async () => {
		const machine = machineWithTree('win32');
		machine.start('outside-child', 904, 900, 21, { readable: false });
		const report = await stopChildTree(100, { deps: machine.deps, timeoutMs: 1000 });
		expect(report.complete).toBe(true);
	});

	test('on Linux, a root that ends when asked still leads to what it started', async () => {
		const machine = machineWithTree('linux');
		const ask = { signals: ['SIGTERM'], waitMs: 50 } as const;
		const root = machine.identity('shell');
		const report = await stopOwned([root], { ask, deps: machine.deps, timeoutMs: 50 });
		expect(machine.stopped).toEqual(['shell', 'worker', 'server']);
		expect(machine.isRunning('outside')).toBe(true);
		expect(report).toMatchObject({ complete: true, survivors: [] });
	});

	test.each(['no start time', 'no hold'])(
		'on Linux, a child with %s before its parent ended keeps the stop unconfirmed',
		async (reason) => {
			for (const ask of [undefined, { signals: ['SIGTERM'], waitMs: 50 } as const]) {
				const machine = new FakeMachine('linux');
				machine.start('shell', 100, SELF, 10);
				machine.start('doubtful', 200, 100, 11, { readable: reason === 'no hold' });
				if (reason === 'no hold') machine.unopenable.add(200);
				// Once its parent ends it belongs to init, and the last look can't link it.
				const root = machine.identity('shell');
				const options = { ...(ask && { ask }), deps: machine.deps, timeoutMs: 50 };
				const report = await stopOwned([root], options);
				expect(machine.stopped).toEqual(['shell']);
				expect(machine.isRunning('doubtful')).toBe(true);
				expect(report).toMatchObject({ complete: false, rootSeen: true, tableRead: true });
			}
		},
	);

	test('on Linux, a child listed late without a start time is waited for before asking', async () => {
		const machine = new FakeMachine('linux');
		machine.start('shell', 100, SELF, 10);
		machine.start('server', 200, 100, 11, { untimedReadings: 2 });
		const ask = { signals: ['SIGTERM'], waitMs: 50 } as const;
		const root = machine.identity('shell');
		const report = await stopOwned([root], { ask, deps: machine.deps, timeoutMs: 1000 });
		expect(machine.stopped).toEqual(['shell', 'server']);
		expect(report.complete).toBe(true);
	});

	test('on Linux, an unread list before asking keeps the stop unconfirmed', async () => {
		const machine = machineWithTree('linux');
		machine.beforeList = () => {
			machine.listFails = !machine.listFails;
		};
		const ask = { signals: ['SIGTERM'], waitMs: 50 } as const;
		const root = machine.identity('shell');
		const report = await stopOwned([root], { ask, deps: machine.deps, timeoutMs: 50 });
		expect(machine.stopped).toEqual(['shell']);
		expect(report).toMatchObject({ complete: false, tableRead: false });
	});

	test('on Windows, asking does nothing and parents still go first', async () => {
		const machine = machineWithTree('win32');
		const ask = { signals: ['SIGINT', 'SIGTERM'], waitMs: 50 } as const;
		const root = machine.identity('shell');
		await stopOwned([root], { ask, deps: machine.deps, timeoutMs: 50 });
		expect(machine.stopped).toEqual(['shell', 'server', 'worker']);
	});

	test('lets go of every process it held', async () => {
		const machine = machineWithTree('win32');
		await stopChildTree(100, { deps: machine.deps, timeoutMs: 50 });
		for (const name of ['shell', 'server', 'worker']) {
			expect(machine.holdsNumberOf(name)).toBe(false);
		}
	});

	test('reports each stop with its name, number and parent', async () => {
		const machine = machineWithTree('win32');
		await stopChildTree(100, { deps: machine.deps, timeoutMs: 50 });
		expect(machine.log.map(({ identity }) => identity)).toEqual([
			{ name: 'shell', pid: 100, ppid: SELF, startId: '10' },
			{ name: 'server', pid: 200, ppid: 100, startId: '11' },
			{ name: 'worker', pid: 300, ppid: 200, startId: '12' },
		]);
	});
});

describe('identifying a recorded number', () => {
	const at = (ms: number): number => ms * 10_000 + 116_444_736_000_000_000;

	test('accepts a process already running when its number was recorded', async () => {
		const machine = new FakeMachine();
		machine.start('app', 100, 1, at(5_000));
		expect(await identifySince(100, 5_000, machine.open)).toMatchObject({ pid: 100 });
	});

	test('refuses one that started afterwards, and one whose start time is unknown', async () => {
		const machine = new FakeMachine();
		machine.start('outside', 100, 1, at(60_000));
		machine.start('unreadable', 101, 1, at(1), { readable: false });
		expect(await identifySince(100, 5_000, machine.open)).toBeNull();
		expect(await identifySince(101, 5_000, machine.open)).toBeNull();
		expect(await identifySince(102, 5_000, machine.open)).toBeNull();
	});

	test('a child must have started after this process did', async () => {
		const machine = new FakeMachine();
		// An old orphan of an earlier process that had this test's number.
		machine.start('outside', 100, SELF, 0);
		expect(await holdChild(100, machine.open)).toBeNull();
	});
});

describe('opening a real process by number', () => {
	test('a number that is not exactly this process opens nothing', async () => {
		const self = await openProcess(SELF);
		self?.release();
		expect(self?.identity).toMatchObject({ pid: SELF, ppid: process.ppid });
		// Windows numbers are multiples of four, and it opens the one below for these.
		if (process.platform !== 'win32') return;
		for (const offset of [1, 2, 3]) expect(await openProcess(SELF + offset)).toBeNull();
	});
});

describe('the test guard', () => {
	test('refuses a real stop, so a test that forgets its fakes fails', async () => {
		const self = await openProcess(SELF);
		expect(self).not.toBeNull();
		await expect(self?.stop()).rejects.toThrow('a test tried to stop the real process');
		self?.release();
		expect(systemStopDeps.open).toBe(openProcess);
	});
});
