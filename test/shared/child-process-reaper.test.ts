import { describe, expect, test } from 'bun:test';

import {
	ChildProcessReaper,
	type ChildProcessReaperOptions,
	type ReapDiagnostic,
} from 'aidd-shared/lib/childProcessReaper';

import { FakeMachine } from '../_helpers/fake-machine.ts';

// Nothing here touches a real process: the machine is a fake, and the preload refuses real stops.

const SELF = process.pid;
const platforms = ['win32', 'linux'] as const;

function reaperOn(
	machine: FakeMachine,
	options: ChildProcessReaperOptions = {},
): { diagnostics: ReapDiagnostic[]; reaper: ChildProcessReaper } {
	const diagnostics: ReapDiagnostic[] = [];
	const reaper = new ChildProcessReaper({
		...machine.deps,
		onReap: (diagnostic) => diagnostics.push(diagnostic),
		readAncestry: () => Promise.resolve([]),
		...options,
	});
	return { diagnostics, reaper };
}

/** Attaches to a backend (100) this test started, and takes the first reading. */
async function attached(machine: FakeMachine, options: ChildProcessReaperOptions = {}) {
	const world = reaperOn(machine, options);
	world.reaper.attach(100);
	await world.reaper.snapshot();
	return world;
}

describe.each(platforms)('ChildProcessReaper on %s stops what the run left', (platform) => {
	test('a server whose shell was seen and has since ended', async () => {
		const machine = new FakeMachine(platform);
		machine.start('backend', 100, SELF, 10);
		machine.start('shell', 200, 100, 11);
		machine.start('server', 300, 200, 12);
		const { diagnostics, reaper } = await attached(machine);
		machine.exit('shell');
		machine.exit('backend');
		expect(await reaper.reap()).toEqual([300]);
		expect(machine.stopped).toEqual(['server']);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0]).toMatchObject({
			decided: true,
			victims: [{ image: 'server', pid: 300 }],
		});
	});

	test('a server first seen in the final reading', async () => {
		const machine = new FakeMachine(platform);
		machine.start('backend', 100, SELF, 10);
		const { reaper } = await attached(machine);
		machine.start('server', 300, 100, 12);
		expect(await reaper.reap()).toEqual([300]);
	});

	test('a backend that is still running, without counting it as left over', async () => {
		const machine = new FakeMachine(platform);
		machine.start('backend', 100, SELF, 10);
		const { reaper } = await attached(machine);
		expect(await reaper.reap()).toEqual([]);
		expect(machine.stopped).toEqual(['backend']);
	});

	test('what it already knew, when the final reading fails, and says it could not decide', async () => {
		const machine = new FakeMachine(platform);
		machine.start('backend', 100, SELF, 10);
		machine.start('server', 300, 100, 12);
		const { diagnostics, reaper } = await attached(machine);
		machine.exit('backend');
		machine.listFails = true;
		expect(await reaper.reap()).toEqual([300]);
		expect(diagnostics[0]?.decided).toBe(false);
	});
});

describe('ChildProcessReaper on Windows', () => {
	test('stops a server started after the last reading by a shell that has ended', async () => {
		const machine = new FakeMachine();
		machine.start('backend', 100, SELF, 10);
		machine.start('shell', 200, 100, 11);
		const { reaper } = await attached(machine);
		machine.start('server', 300, 200, 12);
		machine.exit('shell');
		machine.exit('backend');
		expect(await reaper.reap()).toEqual([300]);
	});

	test('keeps the number of an ended shell from being reused, then lets it go', async () => {
		const machine = new FakeMachine();
		machine.start('backend', 100, SELF, 10);
		machine.start('shell', 200, 100, 11);
		const { reaper } = await attached(machine);
		machine.exit('shell');
		expect(() => machine.start('outside', 200, 1, 50)).toThrow('held');
		await reaper.snapshot(); // sees that it ended
		await Bun.sleep(5);
		await reaper.snapshot(); // a reading that began after that settles its children
		expect(machine.holdsNumberOf('shell')).toBe(false);
		expect(machine.holdsNumberOf('backend')).toBe(true);
		reaper.stop();
		expect(machine.holdsNumberOf('backend')).toBe(false);
	});
});

// The clean-up on 2026-12-23 that very probably closed Summon: every case here has a program that
// isn't the run's, and it has to survive.
describe.each(platforms)('ChildProcessReaper on %s leaves other programs running', (platform) => {
	/** Summon's window (900) and seat (901), started long ago by a launcher (500) that has ended. */
	function withOutsiders(launcher = 500): FakeMachine {
		const machine = new FakeMachine(platform);
		machine.start('window', 900, launcher, 5);
		machine.start('seat', 901, 900, 6);
		machine.start('backend', 100, SELF, 10);
		return machine;
	}

	async function expectOutsidersSurvive(machine: FakeMachine, reaper: ChildProcessReaper) {
		await reaper.reap();
		expect(machine.stopped).not.toContain('window');
		expect(machine.stopped).not.toContain('seat');
		expect(machine.isRunning('window')).toBe(true);
		expect(machine.isRunning('seat')).toBe(true);
	}

	test('1: a test process without a start time gets the number of their ended launcher', async () => {
		const machine = withOutsiders();
		machine.start('test-child', 500, 100, 20, { readable: false });
		const { reaper } = await attached(machine);
		await expectOutsidersSurvive(machine, reaper);
		expect(reaper.trackedPids()).toEqual([]);
	});

	test('1b: the same, with a start time', async () => {
		const machine = withOutsiders();
		machine.start('test-child', 500, 100, 20);
		const { reaper } = await attached(machine);
		await expectOutsidersSurvive(machine, reaper);
		expect(machine.stopped).toContain('test-child');
	});

	test('2: they are younger than the run, under a number without a start time', async () => {
		const machine = new FakeMachine(platform);
		machine.start('backend', 100, SELF, 10);
		machine.start('window', 900, 500, 15);
		machine.start('seat', 901, 900, 16);
		machine.start('test-child', 500, 100, 20, { readable: false });
		const { reaper } = await attached(machine);
		await expectOutsidersSurvive(machine, reaper);
	});

	test('3: a tracked number passes to another program between two readings', async () => {
		const machine = withOutsiders();
		machine.start('shell', 200, 100, 11);
		const { reaper } = await attached(machine);
		machine.exit('shell');
		// Windows can't reuse a number that is held, so there the case can't arise.
		if (platform === 'win32') {
			expect(() => machine.start('outside', 200, 1, 50)).toThrow('held');
		} else {
			machine.start('outside', 200, 1, 50);
			machine.start('outside-child', 201, 200, 51);
		}
		await reaper.snapshot();
		await expectOutsidersSurvive(machine, reaper);
		expect(machine.stopped).toEqual(['backend']);
	});

	test('4: a listed process is replaced before it can be held', async () => {
		const machine = withOutsiders();
		machine.start('test-child', 200, 100, 11);
		const { reaper } = reaperOn(machine, {
			listTable: async () => {
				const rows = await machine.listTable();
				if (machine.isRunning('test-child')) {
					machine.exit('test-child');
					machine.start('outside', 200, 1, 50);
				}
				return rows;
			},
		});
		reaper.attach(100);
		await reaper.snapshot();
		await expectOutsidersSurvive(machine, reaper);
		expect(machine.isRunning('outside')).toBe(true);
	});

	test('5: the backend has ended before it was attached, and they still name its number', async () => {
		const machine = new FakeMachine(platform);
		machine.start('window', 900, 100, 5);
		machine.start('seat', 901, 900, 6);
		const { diagnostics, reaper } = await attached(machine);
		await expectOutsidersSurvive(machine, reaper);
		expect(machine.stopped).toEqual([]);
		expect(diagnostics).toEqual([{ decided: false, victims: [] }]);
	});

	test('5b: a program that is not our child has the backend number', async () => {
		const machine = new FakeMachine(platform);
		machine.start('window', 100, 1, 5);
		machine.start('seat', 901, 100, 6);
		const { reaper } = await attached(machine);
		await expectOutsidersSurvive(machine, reaper);
	});

	test('6: the final reading fails after a tracked number was reused', async () => {
		const machine = withOutsiders();
		machine.start('shell', 200, 100, 11);
		const { reaper } = await attached(machine);
		machine.exit('shell');
		if (platform === 'linux') machine.start('outside', 200, 1, 50);
		machine.listFails = true;
		await expectOutsidersSurvive(machine, reaper);
		expect(machine.stopped).toEqual(['backend']);
	});

	test('7: a program without a start time sits under a process that is ours', async () => {
		const machine = withOutsiders();
		machine.start('shell', 200, 100, 11);
		machine.start('unproven', 300, 200, 12, { readable: false });
		machine.start('under-unproven', 301, 300, 13);
		const { reaper } = await attached(machine);
		await expectOutsidersSurvive(machine, reaper);
		expect(machine.isRunning('unproven')).toBe(true);
		expect(machine.isRunning('under-unproven')).toBe(true);
	});
});

describe('ChildProcessReaper protects the run that owns it', () => {
	test('never stops this process, its ancestors or a declared launcher', async () => {
		const machine = new FakeMachine();
		machine.start('backend', 100, SELF, 10);
		machine.start('leak', 200, 100, 11);
		machine.start('ancestor', 500, 100, 12);
		machine.start('launcher', 600, 100, 13);
		const { reaper } = await attached(machine, {
			protectedPids: [600],
			readAncestry: () => Promise.resolve([{ pid: SELF, ppid: 500 }]),
		});
		expect(await reaper.reap()).toEqual([200]);
		expect(machine.isRunning('ancestor')).toBe(true);
		expect(machine.isRunning('launcher')).toBe(true);
	});

	test('reaps nothing when it was never attached', async () => {
		const machine = new FakeMachine();
		machine.start('outside', 9999, 100, 5);
		expect(await reaperOn(machine).reaper.reap()).toEqual([]);
		expect(machine.stopped).toEqual([]);
	});
});

test('samples densely right after attach, so a short-lived shell is still seen', async () => {
	const machine = new FakeMachine();
	machine.start('backend', 100, SELF, 10);
	let readings = 0;
	machine.beforeList = () => {
		readings += 1;
	};
	const { reaper } = reaperOn(machine);
	try {
		reaper.attach(100);
		await Bun.sleep(1_500);
		expect(readings).toBeGreaterThanOrEqual(3);
	} finally {
		reaper.stop();
	}
});

test('on Windows, an ended shell is kept until its server is listed with a start time', async () => {
	const machine = new FakeMachine();
	machine.start('backend', 100, SELF, 10);
	machine.start('shell', 200, 100, 11);
	const { reaper } = await attached(machine);
	machine.start('server', 300, 200, 12, { untimedReadings: 2 });
	machine.exit('shell');
	// The first reading notes the exit; only one begun later may let the shell go.
	await reaper.snapshot();
	await Bun.sleep(5);
	await reaper.snapshot();
	expect(machine.holdsNumberOf('shell')).toBe(true);
	expect(await reaper.reap()).toEqual([300]);
	expect(machine.stopped).toEqual(['server', 'backend']);
});
