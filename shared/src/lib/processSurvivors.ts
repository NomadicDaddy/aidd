import { sameStartSource } from './childReaperIdentity.ts';
import { isProcessPossiblyAlive } from './processLiveness.ts';
import {
	listProcessTable,
	type ProcessTableEntry,
	type ProcessTableLister,
} from './processTable.ts';

/** A process aidd started, with whatever the process table said about it when it was first seen. */
export type RecordedProcess = Partial<ProcessTableEntry> & Pick<ProcessTableEntry, 'pid'>;

export interface SurvivorDeps {
	isPossiblyAlive?: (pid: number) => boolean;
	listTable?: ProcessTableLister;
	platform?: NodeJS.Platform;
}

/**
 * Does the row now at a recorded pid belong to another process?
 *
 * A start time settles it when both rows carry one from the same source. Windows often gives no
 * start time for a process that refuses a signal, so there a different image name or parent pid
 * counts too: neither changes while a Windows process lives. POSIX re-parents orphans and lets a
 * process replace its image, so there they prove nothing.
 */
function isAnotherProcess(
	recorded: RecordedProcess,
	current: ProcessTableEntry,
	platform: NodeJS.Platform,
): boolean {
	if (sameStartSource(recorded.startId, current.startId)) {
		return recorded.startId !== current.startId;
	}
	if (platform !== 'win32') return false;
	const nameDiffers =
		recorded.name !== undefined && current.name !== undefined && recorded.name !== current.name;
	const parentDiffers = recorded.ppid !== undefined && recorded.ppid !== current.ppid;
	return nameDiffers || parentDiffers;
}

/**
 * The recorded processes that can't be shown to have ended.
 *
 * A pid counts as gone only on evidence: no such process, or a process table read now shows the
 * number belongs to another process. A refused signal, a missing start time, a pid absent from the
 * table and an unreadable table are none of them evidence, so those pids are reported.
 * @param recorded The processes aidd started, as first seen.
 * @param deps The probes; tests pass fakes.
 * @returns The pids still, or possibly still, running.
 */
export async function findSurvivors(
	recorded: readonly RecordedProcess[],
	deps: SurvivorDeps = {},
): Promise<number[]> {
	const {
		isPossiblyAlive = isProcessPossiblyAlive,
		listTable = listProcessTable,
		platform = process.platform,
	} = deps;
	const candidates = recorded.filter(({ pid }) => isPossiblyAlive(pid));
	if (candidates.length === 0) return [];
	const table = await listTable().catch(() => null);
	const rows = new Map((table ?? []).map((entry) => [entry.pid, entry]));
	return candidates
		.filter((candidate) => {
			const current = rows.get(candidate.pid);
			if (current !== undefined && isAnotherProcess(candidate, current, platform))
				return false;
			// The table read takes time, long enough for a process that was ending to be gone.
			return isPossiblyAlive(candidate.pid);
		})
		.map(({ pid }) => pid);
}
