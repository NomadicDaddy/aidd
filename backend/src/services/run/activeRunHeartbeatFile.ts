import {
	activeRunFilePath,
	CLI_ACTIVE_RUN_STALE_MS,
	type CliActiveRunRecord,
} from 'aidd-shared/metadata/active-runs';
import { readFile, rm, stat } from 'node:fs/promises';

import type { WebRunStatus } from '../../types.ts';

export interface ResumeRunInfo {
	projectPath: string;
	runId: string;
}

// One run force-failed by the in-session orphan sweep. Returned to RunService so it can run the
// side effects that depend on resources activeRunQueries does not own: stopping the launch-time
// RunTailWatcher and closing the matching invocation-telemetry row.
export interface SweptRunInfo {
	completedAt: number;
	durationMs: number;
	errorMessage: string;
	runId: string;
	source: string;
}

function isNotFound(err: unknown): boolean {
	return (err as NodeJS.ErrnoException).code === 'ENOENT';
}

/**
 * Reads a run's heartbeat file for the paths that judge a run without a watcher. A read that fails
 * for any reason but ENOENT proves nothing: the file is there and may hold the run's real end, so
 * the run is left for a later look. Content that is no record stays so, since the file is only ever
 * replaced whole, and counts as no file. A file that isn't found is looked for once more, as the
 * watcher does, since one look has missed the file of a run that was working (2026-12-29).
 * @param projectPath - The run's project.
 * @param runId - The run.
 * @returns The record, `unreadable` when the file can't be read now, or undefined without one.
 */
export async function readHeartbeatRecord(
	projectPath: string,
	runId: string,
): Promise<'unreadable' | CliActiveRunRecord | undefined> {
	const path = activeRunFilePath(projectPath, runId);
	let raw: string;
	try {
		raw = await readFile(path, 'utf8').catch((err: unknown) => {
			if (isNotFound(err)) return readFile(path, 'utf8');
			throw err;
		});
	} catch (err) {
		return isNotFound(err) ? undefined : 'unreadable';
	}
	try {
		return JSON.parse(raw) as CliActiveRunRecord;
	} catch {
		return undefined;
	}
}

export function terminalStatusFromHeartbeat(record: CliActiveRunRecord): WebRunStatus {
	if (record.state === 'completed') return 'completed';
	if (record.state === 'stopped') return 'stopped';
	if (record.state === 'waiting_approval') return 'waiting_approval';
	return 'failed';
}

/**
 * Removes the temporary file of a heartbeat whose writer crashed. The CLI writes
 * <id>.json.<pid>.<ts>.tmp and renames it, so a crash between the two leaves it behind for good.
 * One inside the stale window may be a rename in flight and stays.
 * @param tmpPath - The temporary file.
 */
export async function removeStaleHeartbeatTmp(tmpPath: string): Promise<void> {
	try {
		const stats = await stat(tmpPath);
		if (Date.now() - stats.mtimeMs <= CLI_ACTIVE_RUN_STALE_MS) return;
		await rm(tmpPath, { force: true });
	} catch {
		// Raced with the rename or another sweep: nothing to clean up.
	}
}
