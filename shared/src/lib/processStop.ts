/**
 * Stopping a set of processes and everything proven to descend from them.
 *
 * Every process is held first, then stopped through that hold, then the list is read again: a child
 * started between the reading and the stop still names a parent that is held, so the next pass
 * finds it. The stop is finished only when a pass finds nothing new and nothing it can't judge.
 * Nothing is ever stopped by its number alone.
 */

import { setTimeout as sleep } from 'node:timers/promises';

import {
	type HeldProcess,
	holdChild,
	holdProcess,
	openProcess,
	type OpenProcess,
	type StopOutcome,
	type StopSignal,
} from './processHold.ts';
import {
	findOwned,
	identityKey,
	type OwnedParent,
	type ProcessIdentity,
	unprovenChildren,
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
	/**
	 * True only when every root was found, the last reading of the list showed nothing new and no
	 * child that couldn't be judged, and nothing it could link to the roots is left running.
	 */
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
	/**
	 * Signals to send the roots first, one after another, so they can shut down by themselves. What
	 * they started is held before the first one, since an ended root no longer leads to it. Windows
	 * has no such signal for another process, so there this does nothing.
	 */
	ask?: { signals: readonly StopSignal[]; waitMs: number };
	deps?: StopDeps;
	/** Numbers never stopped, nor followed. This process is always among them. */
	spared?: Iterable<number>;
	timeoutMs?: number;
}

/** The pause before reading again for a start time that was missing. */
const REREAD_DELAY_MS = 10;

/** One stop in progress. */
interface StopRun {
	deps: StopDeps;
	/**
	 * Numbers of children seen but not held: no start time, or the hold failed. Kept until each is
	 * held or gone, because on POSIX a child loses the link to its parent once the parent ends.
	 */
	doubts: Set<number>;
	spared: ReadonlySet<number>;
	/** False once a reading of the list has failed. */
	tableRead: boolean;
	targets: Map<string, Target>;
	timeoutMs: number;
}

interface Target {
	held: HeldProcess;
	identity: ProcessIdentity;
	outcome?: StopOutcome;
}

/**
 * Stops `roots` and every process proven to descend from them.
 * @param roots Processes known to belong to the task, by number and start time.
 * @param options The polite signals, the spared numbers, the time to allow, and the primitives.
 * @returns What was stopped and what is still running.
 */
export async function stopOwned(
	roots: readonly ProcessIdentity[],
	options: StopOptions = {},
): Promise<StopReport> {
	const { ask, deps = systemStopDeps, timeoutMs = 1000 } = options;
	const spared = new Set([process.pid, ...(options.spared ?? [])]);
	const run: StopRun = {
		deps,
		doubts: new Set(),
		spared,
		tableRead: true,
		targets: new Map(),
		timeoutMs,
	};
	try {
		for (const root of roots) await take(run, root);
		const rootSeen = roots.length > 0 && run.targets.size === roots.length;
		if (ask !== undefined) await askRoots(run, ask);
		const settled = await stopUntilSettled(run);
		const targets = [...run.targets.values()];
		const survivors = await stillRunning(targets, timeoutMs);
		const stopped = targets
			.filter(({ outcome }) => outcome === 'stopped')
			.map(({ identity }) => identity);
		const complete = rootSeen && settled && survivors.length === 0;
		return { complete, rootSeen, stopped, survivors, tableRead: run.tableRead };
	} finally {
		for (const { held } of run.targets.values()) held.release();
	}
}

/** Holds one process and adds it, unless it is spared, already added or gone. */
async function take({ deps, spared, targets }: StopRun, identity: ProcessIdentity): Promise<void> {
	const key = identityKey(identity);
	if (targets.has(key) || identity.pid <= 1 || spared.has(identity.pid)) return;
	const held = await holdProcess(identity, deps.open);
	if (held !== null) targets.set(key, { held, identity });
}

/** Reads the list and takes what it proves. True when it showed nothing new and nothing in doubt. */
async function takeDescendants(run: StopRun): Promise<boolean> {
	const table = await tableWithin(run.deps, run.timeoutMs);
	if (table === null) {
		run.tableRead = false;
		return false;
	}
	for (const target of run.targets.values()) nameFrom(table, target);
	const found = findOwned(table, asParents(run.targets), run.spared);
	for (const child of found) await take(run, child);
	updateDoubts(run, table, found);
	return found.length + run.doubts.size === 0;
}

function updateDoubts(
	{ doubts, spared, targets }: StopRun,
	table: readonly ProcessTableEntry[],
	found: readonly ProcessIdentity[],
): void {
	const unheld = found.filter((child) => !targets.has(identityKey(child)));
	for (const { pid } of [...unheld, ...unprovenChildren(table, asParents(targets), spared)]) {
		doubts.add(pid);
	}
	const listed = new Set(table.map(({ pid }) => pid));
	const held = new Set([...targets.values()].map(({ identity }) => identity.pid));
	for (const pid of doubts) if (!listed.has(pid) || held.has(pid)) doubts.delete(pid);
}

async function askRoots(run: StopRun, ask: NonNullable<StopOptions['ask']>): Promise<void> {
	const roots = [...run.targets.values()].filter(({ held }) => !held.keepsNumber);
	if (roots.length === 0) return;
	const deadline = Date.now() + run.timeoutMs;
	while (!(await takeDescendants(run)) && run.tableRead && Date.now() < deadline) {
		await sleep(REREAD_DELAY_MS);
	}
	for (const signal of ask.signals) {
		for (const root of roots) await askOne(run, root, signal, ask.waitMs);
	}
}

/** Sends one polite signal and waits for the process to end. A refusal is left to the real stop. */
async function askOne(
	{ deps }: StopRun,
	target: Target,
	signal: StopSignal,
	waitMs: number,
): Promise<void> {
	if (target.outcome !== undefined || (await target.held.stop(signal)) !== 'stopped') return;
	const deadline = Date.now() + waitMs;
	while (!target.held.hasExited() && Date.now() < deadline) await sleep(25);
	if (!target.held.hasExited()) return;
	target.outcome = 'stopped';
	deps.report(target.identity, target.outcome);
}

/** Stops and rereads until a reading shows nothing more to do. False when time ran out first. */
async function stopUntilSettled(run: StopRun): Promise<boolean> {
	const deadline = Date.now() + run.timeoutMs;
	while (run.targets.size > 0) {
		const nothingNew = await takeDescendants(run);
		const stoppedAny = await stopPending(run);
		if (nothingNew && !stoppedAny) return run.tableRead;
		if (!run.tableRead || Date.now() >= deadline) return false;
		if (!stoppedAny) await sleep(REREAD_DELAY_MS);
	}
	return false;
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
function nameFrom(table: readonly ProcessTableEntry[], target: Target): void {
	const { identity } = target;
	if (identity.name !== undefined) return;
	const row = table.find(
		({ pid, startId }) => pid === identity.pid && startId === identity.startId,
	);
	if (row?.name !== undefined) target.identity = { ...identity, name: row.name };
}

/** Stops whatever hasn't been tried yet, children before their parents. False when nothing was. */
async function stopPending({ deps, targets }: StopRun): Promise<boolean> {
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
