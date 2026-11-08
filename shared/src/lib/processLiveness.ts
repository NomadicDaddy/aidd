import { readProcessEntry } from './processTable.ts';

/**
 * Strict liveness for decisions that delete a run's state: only ESRCH ("no such process") counts
 * as gone. EPERM means the process exists but this one may not signal it, as between an elevated
 * and an unelevated run, and any other error is unknown, so both count as possibly alive. Moved
 * from the writer lock, which had it as a private copy. processTree.ts keeps isProcessAlive, which
 * reads every failure as dead, for waiting on an exit and for the stop paths.
 */
export function isProcessPossiblyAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code !== 'ESRCH';
	}
}

/**
 * True only when the process that recorded `startId` is certainly gone: the pid gives ESRCH, or it
 * is running but its start identity differs, so the number now belongs to another process. With no
 * recorded startId, or no current one to compare, a running pid is never called gone.
 */
export async function isProcessDefinitelyGone(
	pid: number,
	startId: string | undefined,
): Promise<boolean> {
	if (!isProcessPossiblyAlive(pid)) return true;
	if (startId === undefined) return false;
	const current = (await readProcessEntry(pid).catch(() => null))?.startId;
	return current !== undefined && current !== startId;
}
