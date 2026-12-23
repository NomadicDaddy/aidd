import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

import { buildProjectCommandEnv } from '../subprocess-env.ts';
import { childPredatesParent } from './childReaperIdentity.ts';
import { resolveExecutable } from './executables.ts';
import { listProcessTable, type ProcessTableEntry } from './processTable.ts';

/**
 * Reads every probe failure as dead, EPERM included. Kept for the kill helpers here and in
 * childProcessReaper.ts, which only choose what to signal and wait for it to exit: a process that
 * answers EPERM refuses the signal too, so waiting on it would only use up the timeout. Anything
 * that decides a run is dead uses isProcessPossiblyAlive (processLiveness.ts), and anything that
 * reports what is left after a kill uses findSurvivors (processSurvivors.ts).
 */
export function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (!isProcessAlive(pid)) return true;
		await sleep(25);
	}
	return !isProcessAlive(pid);
}

/**
 * The tree under `pid`, deepest first, from one process-table snapshot.
 *
 * This is what `taskkill /T` does internally — and why this code does not use it. `/T` walks
 * ParentProcessId with no notion of identity, and Windows keeps reporting a dead parent's number
 * on its orphans forever while freely reissuing that number to a new process. So a `/T` on a
 * recycled pid cascades into whatever tree happens to be hanging off the old number. A detached
 * run is exactly that shape (launch shell exits, relauncher and CLI orphan onto its number), which
 * is how a teardown kill aimed at a leaked child killed the run issuing it.
 *
 * `childPredatesParent` is the check `/T` cannot make: a process that already existed when its
 * claimed parent was created is not that parent's child, whatever the table says. Links that
 * cannot be judged (no start token) are still followed — this narrows the blast radius, it
 * does not require proof to kill.
 */
function collectTreePids(table: ProcessTableEntry[], rootPid: number): number[] {
	const children = new Map<number, ProcessTableEntry[]>();
	const rows = new Map<number, ProcessTableEntry>();
	for (const entry of table) rows.set(entry.pid, entry);
	for (const entry of table) {
		if (entry.pid === entry.ppid || entry.pid <= 1) continue;
		if (childPredatesParent(rows.get(entry.ppid), entry)) continue;
		const siblings = children.get(entry.ppid);
		if (siblings) siblings.push(entry);
		else children.set(entry.ppid, [entry]);
	}

	// Breadth-first, then reversed: children die before the parent that would otherwise notice.
	const ordered: number[] = [rootPid];
	const seen = new Set<number>([process.pid, rootPid]);
	for (let index = 0; index < ordered.length; index += 1) {
		const parentPid = ordered[index];
		if (parentPid === undefined) continue;
		for (const child of children.get(parentPid) ?? []) {
			if (seen.has(child.pid)) continue;
			seen.add(child.pid);
			ordered.push(child.pid);
		}
	}
	return ordered.reverse();
}

/** taskkill accepts repeated /PID, so a whole tree is one spawn. Exit status is not meaningful. */
async function taskkill(pids: number[], timeoutMs: number): Promise<void> {
	const args = ['/f', ...pids.flatMap((pid) => ['/pid', String(pid)])];
	let killer: ReturnType<typeof spawn>;
	try {
		killer = spawn(resolveExecutable('taskkill'), args, {
			env: buildProjectCommandEnv(),
			stdio: 'ignore',
			windowsHide: true,
		});
	} catch {
		// No taskkill on PATH: the same outcome as its spawn error below, nothing killed.
		return;
	}
	await Promise.race([
		new Promise<void>((resolve) => {
			killer.once('close', () => resolve());
			killer.once('error', () => resolve());
		}),
		sleep(timeoutMs),
	]);
}

/** A descendant and the token that says it is still the same process. */
export interface CapturedDescendant {
	pid: number;
	startId?: string | undefined;
}

/**
 * The descendants of `pid`, captured while the parent links still exist.
 *
 * Enumerate before signalling, never after. On POSIX an orphan reparents to init the moment its
 * parent dies, so it is no longer reachable from the root. On Windows the table keeps reporting the
 * dead parent's number, but only until the system reissues it — and a tree walked from a reissued
 * number describes an unrelated process. Capturing first sidesteps both: the snapshot names the
 * processes, and killCapturedDescendants rechecks their identity before killing anything.
 * @param pid The root process.
 * @returns Its descendants, deepest first, or an empty list when the table cannot be read.
 */
export async function captureDescendants(pid: number): Promise<CapturedDescendant[]> {
	const table = await listProcessTable().catch(() => null);
	if (table === null) return [];
	const rows = new Map(table.map((entry) => [entry.pid, entry]));
	return collectTreePids(table, pid)
		.filter((candidate) => candidate !== pid && candidate !== process.pid)
		.map((candidate) => {
			const startId = rows.get(candidate)?.startId;
			return startId === undefined ? { pid: candidate } : { pid: candidate, startId };
		});
}

/**
 * Kills what a captured tree left behind, skipping any pid the operating system has since handed
 * to someone else: a captured start token that no longer matches the live one is a different
 * process wearing a recycled number, and killing it would be the reuse bug this guards against.
 * A descendant captured without a token is still killed — the snapshot is the evidence.
 * @param captured Descendants from captureDescendants, taken before the root was signalled.
 * @param timeoutMs Budget for each kill.
 * @returns How many processes were killed.
 */
export async function killCapturedDescendants(
	captured: readonly CapturedDescendant[],
	timeoutMs = 1000,
): Promise<number> {
	const alive = captured.filter((entry) => isProcessAlive(entry.pid));
	if (alive.length === 0) return 0;
	const table = await listProcessTable().catch(() => null);
	const rows = new Map((table ?? []).map((entry) => [entry.pid, entry]));
	let killed = 0;
	for (const entry of alive) {
		const live = rows.get(entry.pid);
		if (entry.startId !== undefined && live?.startId !== undefined) {
			if (live.startId !== entry.startId) continue;
		}
		await killProcessTree(entry.pid, timeoutMs);
		killed += 1;
	}
	return killed;
}

/**
 * Cross-platform process tree termination.
 *
 * On Windows, enumerates the tree from a process-table snapshot (see collectTreePids) and kills
 * each pid with `taskkill /F`, waiting up to `timeoutMs` for the target to disappear. On POSIX,
 * enumerates the same descendant tree and sends SIGKILL to each pid. This also handles children
 * that are not process-group leaders. Swallows errors from already-exited processes. Safe to call with
 * `undefined` (no-op), and never kills the calling process.
 */
export async function killProcessTree(pid: number | undefined, timeoutMs = 1000): Promise<void> {
	if (pid === undefined || pid === process.pid) return;
	if (!isProcessAlive(pid)) return;
	if (process.platform === 'win32') {
		try {
			// Bounded by the caller's budget: the Toolhelp snapshot is milliseconds, but the
			// PowerShell fallback behind it costs seconds, and a kill that arrives late is worse
			// than one that only reaches the root — which is what the POSIX-style fallthrough and
			// the caller's own retry are for.
			const table = await Promise.race([
				listProcessTable(),
				sleep(timeoutMs, null as null | ProcessTableEntry[]),
			]);
			await taskkill(table === null ? [pid] : collectTreePids(table, pid), timeoutMs);
		} catch {
			// Fall through to direct signal below.
		}
		if (await waitForProcessExit(pid, timeoutMs)) return;
	}
	const table = process.platform === 'win32' ? null : await listProcessTable();
	for (const target of table === null ? [pid] : collectTreePids(table, pid)) {
		try {
			process.kill(target, 'SIGKILL');
		} catch {
			// Process may already have exited.
		}
	}
	await waitForProcessExit(pid, timeoutMs);
}

/** What stopProcessTree can vouch for once it returns. */
export interface TreeStopReport {
	/** True only when the tree was read and every process in it is gone. */
	complete: boolean;
	/**
	 * False when the root had already left the table. POSIX reparents an orphan to init the moment
	 * its parent exits, so the links to its descendants may be gone and the tree cannot be vouched
	 * for; Windows keeps the dead parent's number, but the rule does not depend on which.
	 */
	rootSeen: boolean;
	/** Processes from the tree still alive at the end, the root among them if it survived. */
	survivors: number[];
	/** False when the process table could not be read, so the descendants were never known. */
	tableRead: boolean;
}

/** The process-table and kill primitives stopProcessTree uses; replaced only in tests. */
export interface TreeStopDeps {
	isAlive: (pid: number) => boolean;
	killPids: (pids: number[], timeoutMs: number) => Promise<void>;
	killRoot: (pid: number, timeoutMs: number) => Promise<void>;
	/** Resolves null, or rejects, when the table cannot be read. */
	listTable: () => Promise<null | ProcessTableEntry[]>;
}

async function killPids(pids: number[], timeoutMs: number): Promise<void> {
	if (process.platform === 'win32') {
		await taskkill(pids, timeoutMs);
		return;
	}
	for (const target of pids) {
		try {
			process.kill(target, 'SIGKILL');
		} catch {
			// Process may already have exited.
		}
	}
}

const defaultTreeStopDeps: TreeStopDeps = {
	isAlive: isProcessAlive,
	killPids,
	killRoot: killProcessTree,
	listTable: listProcessTable,
};

/**
 * Stops `pid` and everything under it, and says whether it can vouch for that.
 *
 * killProcessTree cannot: on Windows its snapshot races the kill budget and a lost race kills only
 * the root, and a root that has already exited returns before any descendant is looked at. Here
 * the tree is read once, with no race; every process it links to the root is killed from that one
 * reading and then checked. When the root is no longer in the table, whatever it still links is
 * killed, but the stop is unconfirmed, since an orphan may already have lost its link. A caller
 * that reports a cancellation as finished must not do so on a tree it could not see whole.
 * @param pid The root process.
 * @param timeoutMs Budget for the kill and for the processes to disappear.
 * @param deps The process primitives; tests pass fakes.
 * @returns Whether the whole tree is confirmed gone, and which processes are not.
 */
export async function stopProcessTree(
	pid: number,
	timeoutMs = 1000,
	deps: TreeStopDeps = defaultTreeStopDeps,
): Promise<TreeStopReport> {
	if (pid === process.pid) {
		return { complete: false, rootSeen: true, survivors: [pid], tableRead: false };
	}
	const table = await deps.listTable().catch(() => null);
	if (table === null || table.length === 0) return await stopRootOnly(pid, timeoutMs, deps);
	const rootSeen = table.some((entry) => entry.pid === pid);
	const tree = collectTreePids(table, pid);
	await deps.killPids(tree, timeoutMs);
	const survivors = await survivorsAfter(tree, timeoutMs, deps.isAlive);
	return { complete: rootSeen && survivors.length === 0, rootSeen, survivors, tableRead: true };
}

/** Without a table the descendants are unknown, so the most it can do is the root, unconfirmed. */
async function stopRootOnly(
	pid: number,
	timeoutMs: number,
	deps: TreeStopDeps,
): Promise<TreeStopReport> {
	await deps.killRoot(pid, timeoutMs);
	const survivors = deps.isAlive(pid) ? [pid] : [];
	return { complete: false, rootSeen: false, survivors, tableRead: false };
}

/** The processes of `pids` still alive once they have had `timeoutMs` to disappear. */
async function survivorsAfter(
	pids: number[],
	timeoutMs: number,
	isAlive: (pid: number) => boolean,
): Promise<number[]> {
	const deadline = Date.now() + timeoutMs;
	let survivors = pids.filter((candidate) => isAlive(candidate));
	while (survivors.length > 0 && Date.now() < deadline) {
		await sleep(25);
		survivors = survivors.filter((candidate) => isAlive(candidate));
	}
	return survivors;
}
