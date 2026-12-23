import { describe, expect, test } from 'bun:test';

import type { ProcessTableEntry } from '../../shared/src/lib/processTable.ts';

import {
	findOwned,
	type OwnedParent,
	unprovenChildren,
} from '../../shared/src/lib/processOwnership.ts';
import { startedNoEarlier, startTimeMs } from '../../shared/src/lib/processStart.ts';

const root = { pid: 100, startId: '1000' };

function row(pid: number, ppid: number, startId?: string): ProcessTableEntry {
	return startId === undefined ? { pid, ppid } : { pid, ppid, startId };
}

function owned(
	table: ProcessTableEntry[],
	parents: OwnedParent[] = [root],
	spared: number[] = [],
): number[] {
	return findOwned(table, parents, new Set(spared)).map(({ pid }) => pid);
}

describe('findOwned', () => {
	test('follows a tree through parents that are themselves proven, parents first', () => {
		const table = [
			row(300, 200, '1002'),
			row(200, 100, '1001'),
			row(100, 1, '1000'),
			row(900, 1, '1003'),
		];
		expect(owned(table)).toEqual([200, 300]);
	});

	test.each<[string, ProcessTableEntry]>([
		['has no start time', row(200, 100)],
		['is older than its claimed parent', row(200, 100, '999')],
		['has a start time from another source', row(200, 100, 'proc:5000')],
	])('leaves out a child that %s, and everything under it', (_, child) => {
		expect(owned([row(100, 1, '1000'), child, row(300, 200, '2000')])).toEqual([]);
	});

	test.each<[string, ProcessTableEntry[]]>([
		['is listed without a start time', [row(100, 1)]],
		['is listed under another start time', [row(100, 1, '1500')]],
		['is missing from the list', []],
	])('takes nothing from a parent that %s', (_, parentRow) => {
		expect(owned([...parentRow, row(200, 100, '2000')])).toEqual([]);
	});

	test('a held parent vouches for its children after it has gone', () => {
		const table = [row(200, 100, '2000'), row(300, 100, '500')];
		expect(owned(table, [{ ...root, held: true }])).toEqual([200]);
	});

	test('neither takes a spared process nor follows it', () => {
		const table = [row(100, 1, '1000'), row(200, 100, '1001'), row(300, 200, '1002')];
		expect(owned(table, [root], [200])).toEqual([]);
	});

	test('survives a list that loops', () => {
		const table = [row(100, 200, '1000'), row(200, 100, '1000'), row(100, 100, '1000')];
		expect(owned(table)).toEqual([200]);
	});
});

describe('start times', () => {
	test('compare only within one source, and never when one is missing', () => {
		expect(startedNoEarlier('10', '10')).toBe(true);
		expect(startedNoEarlier('9', '10')).toBe(true);
		expect(startedNoEarlier('10', '9')).toBe(false);
		expect(startedNoEarlier('proc:9', 'proc:10')).toBe(true);
		expect(startedNoEarlier('20261223085001.000001', '20261223085001.000002')).toBe(true);
		expect(startedNoEarlier('Wed Dec 23 08:50:02 2026', 'Wed Dec 23 08:50:01 2026')).toBe(
			false,
		);
		expect(startedNoEarlier('10', 'proc:20')).toBe(false);
		expect(startedNoEarlier(undefined, '10')).toBe(false);
		expect(startedNoEarlier('10', undefined)).toBe(false);
		expect(startedNoEarlier('proc:x', 'proc:y')).toBe(false);
	});

	test('a Windows start time converts to the wall clock', () => {
		expect(startTimeMs('116444736000000000')).toBe(0);
		expect(startTimeMs('116444736010000000')).toBe(1000);
		expect(startTimeMs('20261223085001.000001')).toBeUndefined();
	});
});

describe('unprovenChildren', () => {
	const parent = { pid: 100, startId: 'proc:10' };
	const child = { pid: 200, ppid: 100, startId: 'proc:11' };
	const none = new Set<number>();
	const pids = (rows: ProcessTableEntry[], held = false) =>
		unprovenChildren(rows, [{ ...parent, held }], none).map(({ pid }) => pid);

	test('a child without a start time, while its parent has the number', () => {
		const untimed = { pid: 200, ppid: 100 };
		expect(pids([{ ...parent, ppid: 1 }, untimed])).toEqual([200]);
		expect(pids([untimed], true)).toEqual([200]);
		expect(pids([{ ...parent, ppid: 1 }, child])).toEqual([]);
	});

	test('a child whose parent ended while the list was read', () => {
		expect(pids([child])).toEqual([200]);
		expect(pids([{ pid: 100, ppid: 1 }, child])).toEqual([200]);
	});

	test('not a child of a later process with that number, nor one older than the parent', () => {
		expect(pids([{ pid: 100, ppid: 1, startId: 'proc:50' }, child])).toEqual([]);
		expect(pids([{ ...child, startId: 'proc:5' }])).toEqual([]);
	});
});
