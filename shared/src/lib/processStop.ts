/**
 * Stopping a set of processes and everything proven to descend from them.
 *
 * Every process is held first, then stopped through that hold, then the list is read again: a child
 * started between the reading and the stop still names a parent that is held, so the next pass
 * finds it. Nothing is ever stopped by its number alone.
 */

import { setTimeout as sleep } from 'node:timers/promises';

import {
	type HeldProcess,
	holdChild,
	holdProcess,
	openProcess,
	type OpenProcess,
	type StopOutcome,
} from './processHold.ts';
import {
	findOwned,
	identityKey,
	type OwnedParent,
	type ProcessIdentity,
} from './processOwnership.ts';
import {
	listProcessTable,
	type ProcessTableEntry,
	type ProcessTableLister,
} from './processTable.ts';

/** The process list, the hold and the log; replaced only in tests. */
export interface StopDeps {
	listTable: ProcessTableLister;
	open: OpenProcess;
	/** Told of every process a stop was sent to. */
	report: (identity: ProcessIdentity, outcome: StopOutcome) => void;
}

const OUTCOME_TEXT: Record<Exclude<StopOutcome, 'gone'>, string> = {
	changed: 'left alone (its number now belongs to another process)',
	refused: 'could not stop',
	stopped: 'stopped',
};

/** One line per stop, on stderr: the numbers mean nothing later without the names beside them. */
function reportStop(identity: ProcessIdentity, outcome: StopOutcome): void {
	if (outcome === 'gone') return;
	const parent = identity.ppid === undefined ? '' : `, parent ${String(identity.ppid)}`;
	process.stderr.write(
		`aidd ${OUTCOME_TEXT[outcome]}: ${identity.name ?? 'unnamed process'} ` +
			`(pid ${String(identity.pid)}${parent}, started ${identity.startId})\n`,
	);
}

export const systemStopDeps: StopDeps = {
	listTable: listProcessTable,
	open: openProcess,
	report: reportStop,
};

export interface StopReport {
	/** True only when every root was found, the list was read and nothing is left running. */
	complete: boolean;
	/** False when a root had already gone, so what it started may no longer be linked to it. */
	rootSeen: boolean;
	/** The processes that were stopped, in order. */
	stopped: ProcessIdentity[];
	/** Processes from the tree still running at the end. */
	survivors: number[];
	/** False when the process list couldn't be read, so descendants may be unknown. */
	tableRead: boolean;
}

export interface StopOptions {
	deps?: StopDeps;
	/** Numbers never stopped, nor followed. This process is always among them. */
	spared?: Iterable<number>;
	timeoutMs?: number;
}

interface Target {
	held: HeldProcess;
	identity: ProcessIdentity;
	outcome?: StopOutcome;
}

/**
 * Stops `roots` and every process proven to descend from them.
 * @param roots Processes known to belong to the task, by number and start time.
 * @param options The spared numbers, the time to allow, and the primitives.
 * @returns What was stopped and what is still running.
 */
export async function stopOwned(
	roots: readonly ProcessIdentity[],
	options: StopOptions = {},
): Promise<StopReport> {
	const { deps = systemStopDeps, timeoutMs = 1000 } = options;
	const spared = new Set([process.pid, ...(options.spared ?? [])]);
	const deadline = Date.now() + timeoutMs;
	const targets = new Map<string, Target>();

	async function take(identity: ProcessIdentity): Promise<void> {
		const key = identityKey(identity);
		if (targets.has(key) || identity.pid <= 1 || spared.has(identity.pid)) return;
		const held = await holdProcess(identity, deps.open);
		if (held !== null) targets.set(key, { held, identity });
	}

	try {
		for (const root of roots) await take(root);
		const rootSeen = roots.length > 0 && targets.size === roots.length;
		let tableRead = true;
		while (targets.size > 0) {
			const table = await tableWithin(deps, timeoutMs);
			tableRead &&= table !== null;
			for (const target of targets.values()) nameFrom(table, target);
			for (const child of findOwned(table ?? [], asParents(targets), spared)) {
				await take(child);
			}
			if (!(await stopPending(targets, deps)) || !tableRead || Date.now() >= deadline) break;
		}
		const survivors = await stillRunning([...targets.values()], timeoutMs);
		const stopped = [...targets.values()]
			.filter(({ outcome }) => outcome === 'stopped')
			.map(({ identity }) => identity);
		const complete = rootSeen && tableRead && survivors.length === 0;
		return { complete, rootSeen, stopped, survivors, tableRead };
	} finally {
		for (const { held } of targets.values()) held.release();
	}
}

/**
 * Stops a child this process started, and everything proven to descend from it.
 * @param pid The child's number, from the handle its spawn returned.
 * @param options As for {@link stopOwned}.
 * @returns The report; nothing is stopped when that number isn't a child of this process.
 */
export async function stopChildTree(
	pid: number | undefined,
	options: StopOptions = {},
): Promise<StopReport> {
	const { open } = options.deps ?? systemStopDeps;
	const child = pid === undefined ? null : await holdChild(pid, open);
	try {
		return await stopOwned(child === null ? [] : [child.identity], options);
	} finally {
		child?.release();
	}
}

function asParents(targets: ReadonlyMap<string, Target>): OwnedParent[] {
	return [...targets.values()].map(({ held, identity }) => ({
		...identity,
		held: held.keepsNumber,
	}));
}

/** A process opened by number has no name until the list gives one. */
function nameFrom(table: null | ProcessTableEntry[], target: Target): void {
	const { identity } = target;
	if (identity.name !== undefined) return;
	const row = table?.find(
		({ pid, startId }) => pid === identity.pid && startId === identity.startId,
	);
	if (row?.name !== undefined) target.identity = { ...identity, name: row.name };
}

/** Stops whatever hasn't been tried yet, children before their parents. False when nothing was. */
async function stopPending(targets: ReadonlyMap<string, Target>, deps: StopDeps): Promise<boolean> {
	const pending = [...targets.values()].filter(({ outcome }) => outcome === undefined).reverse();
	for (const target of pending) {
		target.outcome = await target.held.stop();
		deps.report(target.identity, target.outcome);
	}
	return pending.length > 0;
}

/** The process list, or null when it fails or takes longer than the stop can wait for it. */
async function tableWithin(deps: StopDeps, ms: number): Promise<null | ProcessTableEntry[]> {
	const controller = new AbortController();
	const timeout = sleep(ms, null, { signal: controller.signal }).catch(() => null);
	try {
		return await Promise.race([deps.listTable().catch(() => null), timeout]);
	} finally {
		controller.abort();
	}
}

async function stillRunning(targets: readonly Target[], timeoutMs: number): Promise<number[]> {
	const deadline = Date.now() + timeoutMs;
	const isRunning = ({ held, outcome }: Target): boolean =>
		outcome !== 'changed' && outcome !== 'gone' && !held.hasExited();
	let running = targets.filter(isRunning);
	while (running.length > 0 && Date.now() < deadline) {
		await sleep(25);
		running = running.filter(isRunning);
	}
	return running.map(({ identity }) => identity.pid);
}
