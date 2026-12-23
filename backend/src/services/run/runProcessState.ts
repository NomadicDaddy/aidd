import { isProcessDefinitelyGone, isProcessPossiblyAlive } from 'aidd-shared/lib/processLiveness';
import { stopOwned } from 'aidd-shared/lib/processStop';
import {
	activeRunFilePath,
	CLI_ACTIVE_RUN_STALE_MS,
	type CliActiveRunRecord,
	runProcessLiveness,
} from 'aidd-shared/metadata/active-runs';
import { runStopFilePath } from 'aidd-shared/metadata/paths';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

// What Stop and Kill can know about a run's process: whether it is there to signal, and its stop file.

async function readHeartbeat(
	projectPath: string,
	runId: string,
): Promise<CliActiveRunRecord | undefined> {
	try {
		const raw = await readFile(activeRunFilePath(projectPath, runId), 'utf8');
		return JSON.parse(raw) as CliActiveRunRecord;
	} catch {
		return undefined;
	}
}

export async function clearRunStopFile(projectPath: string, runId: string): Promise<void> {
	await rm(runStopFilePath(projectPath, runId), { force: true });
}

// The request a run reads before its first iteration and between iterations: it stops.
export async function leaveStopRequest(projectPath: string, runId: string): Promise<string> {
	const stopFile = runStopFilePath(projectPath, runId);
	await mkdir(dirname(stopFile), { recursive: true });
	await writeFile(stopFile, `${new Date().toISOString()}\n`);
	return stopFile;
}

// Whether a run's process is there. A pid is dead only when no such process exists: one that refuses
// a signal, as a run started as administrator does, is still working.
//
// `starting` is the one case that is neither: no heartbeat and no pid, inside the startup window.
// A detached launch records its pid only with the first heartbeat, and on Windows the launch
// bridge never records one, so a run that is seconds old looks exactly like a dead one. The orphan
// sweep already spares it (activeRunSweep.ts); Stop and Kill have to agree, or they mark the row
// terminal while the child is still coming up and it then runs with nothing able to stop it.
//
// A fresh heartbeat makes the run alive. Without one, the pid may since belong to an unrelated
// process, so its recorded start identity decides (managed-run-launcher and detached-web-runs, the
// row-pid sentence): a match is this run, still working but failing to write its heartbeat, and a
// mismatch is a dead run. An identity that can't be established (none recorded, or unreadable) is
// neither: the caller leaves a stop request, as for a run still starting, so the real run still
// ends itself.
export interface ResolvedRunProcess {
	alive: boolean;
	pid: null | number;
	/** The start identity recorded beside `pid`; Kill signals only a process that still has it. */
	startId: null | string;
	starting: boolean;
	/** A live row pid whose identity couldn't be confirmed, so it wasn't treated as the run. */
	unconfirmedPid: null | number;
}

export async function resolveRunProcess(
	projectPath: string,
	runId: string,
	row: { pid: null | number; pidStartId: null | string },
	startedAt: number,
): Promise<ResolvedRunProcess> {
	const heartbeat = await readHeartbeat(projectPath, runId);
	const pid = heartbeat?.pid ?? row.pid ?? null;
	const dead = { alive: false, pid: null, startId: null, starting: false, unconfirmedPid: null };
	if (pid === null) {
		const starting = !heartbeat && Date.now() - startedAt <= CLI_ACTIVE_RUN_STALE_MS;
		return { ...dead, starting };
	}
	const startId = heartbeat ? (heartbeat.pidStartId ?? null) : row.pidStartId;
	const fresh =
		heartbeat !== undefined && Date.now() - heartbeat.heartbeatAt <= CLI_ACTIVE_RUN_STALE_MS;
	const liveness =
		fresh && isProcessPossiblyAlive(pid) ? 'alive' : await runProcessLiveness(pid, startId);
	if (liveness === 'dead') return dead;
	if (liveness === 'unknown') return { ...dead, starting: true, unconfirmedPid: pid };
	return { alive: true, pid, startId, starting: false, unconfirmedPid: null };
}

/** How long Kill waits, after signalling, for a run's process to be gone. */
const KILL_SETTLE_MS = 3_000;

/**
 * Ends an established run's process, and says whether it is gone.
 *
 * Only a process whose start identity matches the recorded one is signalled, however fresh the
 * heartbeat is. The signal may be refused, or there may be nothing safe to signal, so the answer
 * comes from looking at the process afterwards. When it was never confirmed as the run, a start
 * identity that differs says nothing new, and only its exit counts.
 * @param pid - The run's recorded pid.
 * @param startId - The start identity recorded beside it.
 * @returns True once the process has ended, false when it is still, or possibly still, running.
 */
export async function endRunProcess(pid: number, startId: null | string): Promise<boolean> {
	const confirmed = (await runProcessLiveness(pid, startId)) === 'alive';
	if (confirmed && startId !== null) await stopOwned([{ pid, startId }]).catch(() => undefined);
	const isGone = async (): Promise<boolean> =>
		confirmed
			? await isProcessDefinitelyGone(pid, startId ?? undefined)
			: !isProcessPossiblyAlive(pid);
	const deadline = Date.now() + KILL_SETTLE_MS;
	while (!(await isGone())) {
		if (Date.now() >= deadline) return false;
		await Bun.sleep(200);
	}
	return true;
}
