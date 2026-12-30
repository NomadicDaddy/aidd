import {
	CLI_ACTIVE_RUN_STALE_MS,
	type CliActiveRunRecord,
	runProcessLiveness,
} from 'aidd-shared/metadata/active-runs';
import { eq } from 'drizzle-orm';
import { stat } from 'node:fs/promises';

import type { WebRunStatus } from '../../types.ts';

import { withSqliteRetry } from '../../db/retry.ts';
import { runs } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import {
	type HeartbeatWatcherContext,
	TERMINAL_HEARTBEAT_STATES,
} from './heartbeatWatcherTypes.ts';
import { TERMINAL_STATUSES } from './types.ts';

/** One stretch of time in which a run's heartbeat file was not in its folder. */
export interface MissingHeartbeat {
	/** Whether the run's process was seen, or could not be ruled out, while the file was missing. */
	seenAlive: boolean;
	/** When a listing first came back without the file (epoch ms). */
	since: number;
}

/**
 * What a missing heartbeat file says about its run, judged like an old heartbeat: by the pid and
 * start time of the last record that was read. An identity that can't be compared keeps the run.
 * Without a recorded pid only time can tell, so the file gets as long to come back as a heartbeat
 * gets before it is stale.
 * @param record - The last record read from the file.
 * @param since - When the file was first missed (epoch ms).
 * @returns `alive` to keep the run, `waiting` to keep it for now, `dead` when it is gone.
 */
export async function missingFileVerdict(
	record: CliActiveRunRecord,
	since: number,
): Promise<'alive' | 'dead' | 'waiting'> {
	if (record.pid === null) {
		return Date.now() - since > CLI_ACTIVE_RUN_STALE_MS ? 'dead' : 'waiting';
	}
	const liveness = await runProcessLiveness(record.pid, record.pidStartId ?? null);
	return liveness === 'dead' ? 'dead' : 'alive';
}

/**
 * Looks for the file itself, not for a listing of its folder. Only ENOENT is missing: a file that
 * can't be read at the moment, as while Windows replaces it, is still there.
 * @param path - The run's heartbeat file.
 * @returns True when there is no such file.
 */
export async function isHeartbeatFileGone(path: string): Promise<boolean> {
	try {
		await stat(path);
		return false;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === 'ENOENT';
	}
}

/**
 * Whether nothing is left to book for a run: its row is terminal, or it has none and its last
 * record says it ended. A run started in a terminal has no row until it ends.
 * @param ctx - The watcher's context.
 * @param record - The last record read from the file.
 * @returns True when only the tracking of the run remains to be dropped.
 */
export async function isRunClosed(
	ctx: HeartbeatWatcherContext,
	record: CliActiveRunRecord,
): Promise<boolean> {
	const rows = await withSqliteRetry(
		() => ctx.db.select({ status: runs.status }).from(runs).where(eq(runs.id, record.id)),
		{ label: 'heartbeat.missingStatus' },
	);
	const status = rows[0]?.status;
	if (status === undefined) return TERMINAL_HEARTBEAT_STATES.has(record.state);
	return TERMINAL_STATUSES.has(status as WebRunStatus);
}

export function logHeartbeatReturned(runId: string, missing: MissingHeartbeat): void {
	webLogger.warn(
		{ missingMs: Date.now() - missing.since, runId },
		'Heartbeat file was missing for a time and is back; the run was kept',
	);
}

export function logHeartbeatNeverReturned(runId: string, missing: MissingHeartbeat): void {
	if (!missing.seenAlive) return;
	webLogger.warn(
		{ missingMs: Date.now() - missing.since, runId },
		'Heartbeat file was missing while the run was still working and never came back',
	);
}
