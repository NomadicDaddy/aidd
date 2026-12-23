import { describe, expect, test } from 'bun:test';

import { ChildProcessReaper } from '../../shared/src/lib/childProcessReaper.ts';
import { findSurvivors, type RecordedProcess } from '../../shared/src/lib/processSurvivors.ts';
import type { ProcessTableEntry } from '../../shared/src/lib/processTable.ts';

import { FakeMachine } from '../_helpers/fake-machine.ts';

// After a kill, a process that answered EPERM was counted as gone, so an elevated leftover was
// never reported. A pid now counts as gone only on evidence.

const PID = 4242;
const recorded = { name: 'bun.exe', pid: PID, ppid: 100, startId: '134000000000000000' };

function check(
	current: null | ProcessTableEntry[],
	options: {
		platform?: NodeJS.Platform;
		recorded?: RecordedProcess;
	} = {},
): Promise<number[]> {
	return findSurvivors([options.recorded ?? recorded], {
		isPossiblyAlive: () => true,
		listTable: () => Promise.resolve(current),
		platform: options.platform ?? 'win32',
	});
}

describe('a pid counts as gone only on evidence', () => {
	test('no such process, before the table is read or by the time it has been', async () => {
		let reads = 0;
		const listTable = () => {
			reads += 1;
			return Promise.resolve([recorded]);
		};
		expect(
			await findSurvivors([recorded], { isPossiblyAlive: () => false, listTable }),
		).toEqual([]);
		expect(reads).toBe(0);
		let probes = 0;
		const isPossiblyAlive = () => ++probes === 1;
		expect(await findSurvivors([recorded], { isPossiblyAlive, listTable })).toEqual([]);
	});

	test('a different start time', async () => {
		const current = { ...recorded, startId: '134000000000000001' };
		expect(await check([current])).toEqual([]);
		expect(
			await check([{ ...recorded, startId: 'proc:9' }], {
				platform: 'linux',
				recorded: { ...recorded, startId: 'proc:8' },
			}),
		).toEqual([]);
	});

	test('on Windows, a different image name or parent when the start time is unreadable', async () => {
		expect(await check([{ name: 'other.exe', pid: PID, ppid: 100 }])).toEqual([]);
		expect(await check([{ name: 'bun.exe', pid: PID, ppid: 101 }])).toEqual([]);
		// POSIX re-parents an orphan and lets a process replace its image.
		expect(await check([{ name: 'other', pid: PID, ppid: 1 }], { platform: 'linux' })).toEqual([
			PID,
		]);
	});
});

describe('every other pid is a survivor', () => {
	test.each<[string, null | ProcessTableEntry[], RecordedProcess]>([
		['its start time matches', [recorded], recorded],
		['its start time became unreadable', [{ name: 'bun.exe', pid: PID, ppid: 100 }], recorded],
		['no start time was recorded', [recorded], { name: 'bun.exe', pid: PID, ppid: 100 }],
		['nothing but the pid was recorded', [recorded], { pid: PID }],
		// The PowerShell fallback writes start times another way and reports no name.
		[
			'the table came from another source',
			[{ pid: PID, ppid: 100, startId: '20261222191500.123456' }],
			recorded,
		],
		['it is missing from the table', [], recorded],
		['the table could not be read', null, recorded],
	])('%s', async (_, current, row) => {
		expect(await check(current, { recorded: row })).toEqual([PID]);
	});

	test('a table read that throws', async () => {
		const survivors = await findSurvivors([recorded], {
			isPossiblyAlive: () => true,
			listTable: () => Promise.reject(new Error('no table')),
		});
		expect(survivors).toEqual([PID]);
	});
});

test('the reaper hands over the root and its descendants as first seen', async () => {
	const machine = new FakeMachine();
	machine.start('root', 100, process.pid, 10);
	machine.start('bun.exe', PID, 100, 20);
	const reaper = new ChildProcessReaper(machine.deps);
	expect(reaper.trackedProcesses()).toEqual([]);
	reaper.attach(100);
	await reaper.snapshot();
	reaper.stop();
	expect(reaper.trackedProcesses()).toEqual([
		{ pid: 100, ppid: process.pid, startId: '10' },
		{ ...recorded, startId: '20' },
	]);
});
