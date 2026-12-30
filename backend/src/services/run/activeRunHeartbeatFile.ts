import { activeRunFilePath, type CliActiveRunRecord } from 'aidd-shared/metadata/active-runs';
import { readFile } from 'node:fs/promises';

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

/**
 * Reads a run's heartbeat file for the paths that judge a run without a watcher. A read that fails
 * for any reason but ENOENT proves nothing: the file is there and may hold the run's real end, so
 * the run is left for a later look. Content that is no record stays so, since the file is only ever
 * replaced whole, and counts as no file.
 * @param projectPath - The run's project.
 * @param runId - The run.
 * @returns The record, `unreadable` when the file can't be read now, or undefined without one.
 */
export async function readHeartbeatRecord(
	projectPath: string,
	runId: string,
): Promise<'unreadable' | CliActiveRunRecord | undefined> {
	let raw: string;
	try {
		raw = await readFile(activeRunFilePath(projectPath, runId), 'utf8');
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : 'unreadable';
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
