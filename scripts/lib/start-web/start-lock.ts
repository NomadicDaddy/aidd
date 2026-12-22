import {
	ownProcessStartId,
	runProcessLiveness,
	type RunProcessLiveness,
} from 'aidd-shared/metadata/active-runs/liveness';
import { linkSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';

/**
 * One `start:web` at a time per checkout, so two starts never build into the same dist or race
 * each other through stop, swap and spawn. The lock is held from before the frontend check until
 * the new backend is ready.
 *
 * - **Taking it:** the holder's record (pid, start time) is written whole to a private file, then
 *   hard-linked to the lock path. A link fails when the path exists, so one start wins, and a
 *   reader never sees a half-written lock.
 * - **A held lock** refuses the start. A holder whose pid is gone, or whose pid now belongs to a
 *   process with another start time (Windows reuses pids), is dead.
 * - **A dead holder** is taken over through a marker named for that holder, created exclusively,
 *   so of several starts that find the same dead holder one takes it over. The winner checks the
 *   lock still holds that record, replaces it, and removes the marker last, so a slower start that
 *   creates the marker later reads the new lock and refuses. A start that dies mid-takeover leaves
 *   the marker, and its refusal names the path to remove.
 * - **A link at the lock path** is refused: an exclusive create follows a dangling link on
 *   Windows.
 */
type StartLock = { kind: 'held'; reason: string } | { kind: 'taken'; release: () => void };

export interface StartLockDeps {
	liveness: (pid: number, startId: null | string) => Promise<RunProcessLiveness>;
	ownStartId: () => Promise<null | string>;
	pid: number;
}

const defaultDeps: StartLockDeps = {
	liveness: (pid, startId) => runProcessLiveness(pid, startId),
	ownStartId: () => ownProcessStartId(),
	pid: process.pid,
};

function readText(path: string): null | string {
	try {
		return readFileSync(path, 'utf8');
	} catch {
		return null;
	}
}

function errorCode(error: unknown): string {
	return (error as NodeJS.ErrnoException).code ?? 'unknown error';
}

/** Creates `path` holding `record`, or returns false when something already stands there. */
function createExclusive(path: string, record: string, pid: number): boolean {
	const staging = `${path}.${pid}.new`;
	writeFileSync(staging, record, 'utf8');
	try {
		linkSync(staging, path);
		return true;
	} catch (err) {
		if (errorCode(err) === 'EEXIST') return false;
		throw err;
	} finally {
		unlinkSync(staging);
	}
}

function parseHolder(text: string): { pid: number; startId: null | string } | null {
	try {
		const value = JSON.parse(text) as { pid?: unknown; startId?: unknown };
		if (typeof value.pid !== 'number' || !Number.isInteger(value.pid)) return null;
		return {
			pid: value.pid,
			startId: typeof value.startId === 'string' ? value.startId : null,
		};
	} catch {
		return null;
	}
}

function releaser(path: string, record: string): () => void {
	return () => {
		// Only our own record: a lock taken over after we died is someone else's now.
		if (readText(path) === record) unlinkSync(path);
	};
}

/** Takes over a lock whose holder is dead; null when this start won, else why it refused. */
function takeOver(
	path: string,
	dead: { pid: number; record: string },
	ours: { pid: number; record: string },
): null | string {
	const marker = `${path}.takeover-${dead.pid}`;
	if (!createExclusive(marker, ours.record, ours.pid)) {
		return `another start is taking over the lock of dead pid ${dead.pid}; if none is, remove ${marker}`;
	}
	try {
		if (readText(path) !== dead.record) return 'the start lock changed while it was taken over';
		unlinkSync(path);
		return createExclusive(path, ours.record, ours.pid)
			? null
			: 'another start took the lock first';
	} finally {
		unlinkSync(marker);
	}
}

async function decideHeld(
	path: string,
	current: string,
	ours: { pid: number; record: string },
	deps: StartLockDeps,
): Promise<StartLock> {
	const holder = parseHolder(current);
	if (holder === null) {
		return { kind: 'held', reason: `${path} is unreadable; remove it if no start is running` };
	}
	if ((await deps.liveness(holder.pid, holder.startId)) !== 'dead') {
		return { kind: 'held', reason: `another start:web (pid ${holder.pid}) holds ${path}` };
	}
	const refused = takeOver(path, { pid: holder.pid, record: current }, ours);
	if (refused !== null) return { kind: 'held', reason: refused };
	return { kind: 'taken', release: releaser(path, ours.record) };
}

function isLink(path: string): boolean {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
}

/**
 * Takes the start lock at `path`, or says why not. A filesystem error, such as a volume without
 * hard links, refuses with its code rather than throwing.
 */
export async function acquireStartLock(
	path: string,
	deps: StartLockDeps = defaultDeps,
): Promise<StartLock> {
	try {
		return await tryAcquire(path, deps);
	} catch (err) {
		return { kind: 'held', reason: `could not take ${path} (${errorCode(err)})` };
	}
}

async function tryAcquire(path: string, deps: StartLockDeps): Promise<StartLock> {
	if (isLink(path)) {
		return { kind: 'held', reason: `${path} is a link; remove it and start again` };
	}
	const record = JSON.stringify({
		at: new Date().toISOString(),
		pid: deps.pid,
		startId: await deps.ownStartId(),
	});
	if (createExclusive(path, record, deps.pid)) {
		return { kind: 'taken', release: releaser(path, record) };
	}
	const current = readText(path);
	if (current === null) {
		return { kind: 'held', reason: `${path} vanished while it was read; start again` };
	}
	return decideHeld(path, current, { pid: deps.pid, record }, deps);
}
