/**
 * Which processes belong to a task: the one rule every clean-up in aidd uses.
 *
 * Both platforms describe a tree only by parent numbers, and a number is not an identity. Windows
 * keeps a dead parent's number on its children for as long as they live, and gives that number to
 * the next process that needs one. On 2026-12-23 a test process very probably inherited the number
 * of the program that had launched Summon, was listed without a start time, and everything under
 * Summon's window was then stopped as leftover test processes.
 *
 * So a process belongs to a task only on evidence:
 * - its parent is already known to belong;
 * - that parent still held the number when the list was read: it is in the same list under the same
 *   start time, or aidd holds it open so its number can't be reused;
 * - it started no earlier than that parent.
 *
 * Anything missing means it isn't ours, and it is left running. A leftover server holds a port and
 * the next start says so; a wrong stop takes down something that was never aidd's.
 */

import type { ProcessTableEntry } from './processTable.ts';

import { startedNoEarlier } from './processStart.ts';

/** A process and the start time that tells it from the next one given the same number. */
export interface ProcessIdentity {
	name?: string;
	pid: number;
	ppid?: number;
	startId: string;
}

export interface OwnedParent extends ProcessIdentity {
	/** True while aidd holds the process open, so its number still names it even after it ends. */
	held?: boolean;
}

/** The row as an identity, or undefined when the list gave no start time for it. */
export function identityOf(row: ProcessTableEntry | undefined): ProcessIdentity | undefined {
	if (row?.startId === undefined) return undefined;
	return { ...row, startId: row.startId };
}

/**
 * Finds every process in one list that is proven to descend from `parents`.
 * @param table One reading of the process list.
 * @param parents Processes already known to belong.
 * @param spared Numbers that are never taken, nor followed to their children.
 * @returns The new ones, each parent before its children.
 */
export function findOwned(
	table: readonly ProcessTableEntry[],
	parents: Iterable<OwnedParent>,
	spared: ReadonlySet<number>,
): ProcessIdentity[] {
	const rows = new Map(table.map((entry) => [entry.pid, entry]));
	const children = new Map<number, ProcessTableEntry[]>();
	for (const entry of table) {
		const siblings = children.get(entry.ppid);
		if (siblings) siblings.push(entry);
		else children.set(entry.ppid, [entry]);
	}

	const queue: OwnedParent[] = [...parents];
	const known = new Set(queue.map(identityKey));
	const found: ProcessIdentity[] = [];
	for (let index = 0; index < queue.length; index += 1) {
		const parent = queue[index];
		if (parent === undefined || spared.has(parent.pid)) continue;
		if (!holdsNumber(parent, rows)) continue;
		for (const row of children.get(parent.pid) ?? []) {
			const child = identityOf(row);
			if (child === undefined || child.pid <= 1 || spared.has(child.pid)) continue;
			if (!startedNoEarlier(parent.startId, child.startId)) continue;
			if (known.has(identityKey(child))) continue;
			known.add(identityKey(child));
			found.push(child);
			queue.push(child);
		}
	}
	return found;
}

/**
 * Finds the rows that may be children of `parents` but can't be judged from this reading: the row
 * has no start time, or its parent ended while the list was read, so the parent's own row is
 * missing or has none. They are left running, but nothing may be called finished because of them.
 * @param table One reading of the process list.
 * @param parents Processes already known to belong.
 * @param spared Numbers that are never taken, nor followed to their children.
 * @returns Those rows.
 */
export function unprovenChildren(
	table: readonly ProcessTableEntry[],
	parents: Iterable<OwnedParent>,
	spared: ReadonlySet<number>,
): ProcessTableEntry[] {
	const rows = new Map(table.map((entry) => [entry.pid, entry]));
	const byNumber = new Map([...parents].map((parent) => [parent.pid, parent]));
	return table.filter((row) => {
		const parent = byNumber.get(row.ppid);
		if (parent === undefined || spared.has(parent.pid)) return false;
		if (row.pid <= 1 || spared.has(row.pid) || byNumber.has(row.pid)) return false;
		if (holdsNumber(parent, rows)) return row.startId === undefined;
		if (rows.get(parent.pid)?.startId !== undefined) return false;
		return row.startId === undefined || startedNoEarlier(parent.startId, row.startId);
	});
}

/** True when the parent's number still named it as the list was read. */
function holdsNumber(parent: OwnedParent, rows: ReadonlyMap<number, ProcessTableEntry>): boolean {
	return parent.held === true || rows.get(parent.pid)?.startId === parent.startId;
}

/** Number and start time together: the same number under another start time is another process. */
export function identityKey(identity: ProcessIdentity): string {
	return `${String(identity.pid)}@${identity.startId}`;
}
