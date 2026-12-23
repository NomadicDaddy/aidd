import { findOwned, type ProcessIdentity } from './processOwnership.ts';
import { listProcessTable, type ProcessTableLister } from './processTable.ts';

/**
 * Reads every probe failure as dead, EPERM included, for code that only waits for a process it
 * already stopped. Anything that decides a run is dead uses isProcessPossiblyAlive
 * (processLiveness.ts), and anything that reports what is left after a stop uses findSurvivors
 * (processSurvivors.ts).
 */
export function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/**
 * The descendants of `root`, captured while the parent links still exist.
 *
 * Capture before stopping the root, never after: once it is gone, POSIX hands its children to init
 * and Windows can give its number to another process, so nothing links them to it any more.
 * @param root The root process, by number and start time.
 * @param listTable Reads the process list.
 * @returns Its proven descendants, each parent before its children; none when the list can't be read.
 */
export async function captureDescendants(
	root: ProcessIdentity,
	listTable: ProcessTableLister = listProcessTable,
): Promise<ProcessIdentity[]> {
	const table = await listTable().catch(() => null);
	return findOwned(table ?? [], [root], new Set([process.pid]));
}
