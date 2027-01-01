import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';

import { writeFileAtomic } from '../lib/atomicWrite.ts';
import { scrubSecrets } from '../lib/secretScrubber.ts';
import { runProcessLiveness } from './active-runs/liveness.ts';
import { ACTIVE_RUNS_DIR, activeRunFilePath, activeRunsDir } from './active-runs/locate.ts';
import {
	ACTIVE_RUN_TEMP_STALE_MS,
	CLI_ACTIVE_RUN_STALE_MS,
	type CliActiveRunRecord,
	COMPLETED_RUN_TTL_MS,
	isCliRunTerminal,
	parseCliActiveRunRecord,
} from './active-runs/record.ts';
import { metadataPath } from './paths.ts';

export { createCliActiveRunRecord } from './active-runs/create-record.ts';
export {
	EXT_APP_UNAVAILABLE_ENV,
	EXT_APP_URL_ENV,
	EXT_LOG_PATH_ENV,
	EXT_PIPELINE_SESSION_ID_ENV,
	EXT_RUN_DRIVER_ID_ENV,
	EXT_RUN_DRIVER_KIND_ENV,
	EXT_RUN_DRIVER_SHA256_ENV,
	EXT_RUN_ID_ENV,
	EXT_RUN_INITIATOR_ENV,
	EXT_RUN_SOURCE_ENV,
	isCliActiveRunSuppressed,
	SUPPRESS_CLI_ACTIVE_RUN_ENV,
} from './active-runs/environment.ts';
export {
	ownProcessStartId,
	runProcessLiveness,
	type RunProcessLiveness,
} from './active-runs/liveness.ts';
export { activeRunFilePath, activeRunsDir } from './active-runs/locate.ts';
export {
	asRunInitiator,
	type CliActiveRunSource,
	isCliActiveRunSource,
	type RunInitiator,
} from './active-runs/provenance.ts';
export {
	CLI_ACTIVE_RUN_STALE_MS,
	type CliActiveRunRecord,
	isCliRunTerminal,
} from './active-runs/record.ts';

function isMissingPathError(error: unknown): boolean {
	return (
		typeof error === 'object' &&
		error !== null &&
		'code' in error &&
		(error as { code?: unknown }).code === 'ENOENT'
	);
}

function scrubText(text: null | string): null | string {
	return text === null ? null : scrubSecrets(text);
}

/** Enough of a backend's error to act on. */
const ERROR_MESSAGE_MAX = 1_000;

/**
 * Write a run's live record. Its two summaries and the backend's error are text the panel stores, so
 * they are scrubbed like the ledger's, and the error is cut after that. Every other field is written
 * as given, because the recorded command arguments replay the run.
 */
export async function writeCliActiveRunRecord(record: CliActiveRunRecord): Promise<void> {
	const dir = activeRunsDir(record.projectPath);
	await mkdir(dir, { recursive: true });
	const scrubbed: CliActiveRunRecord = {
		...record,
		aiSummary: scrubText(record.aiSummary),
		errorMessage: scrubText(record.errorMessage)?.slice(0, ERROR_MESSAGE_MAX) ?? null,
		summary: scrubText(record.summary),
	};
	// The CLI heartbeat and the web supervisor both write this record; each write lands whole.
	await writeFileAtomic(
		activeRunFilePath(record.projectPath, record.id),
		`${JSON.stringify(scrubbed, null, 2)}\n`,
	);
}

// Best-effort removal of orphaned atomic-write temp files. Normal writes self-clean via the
// try/finally above; this only reclaims temps left by a hard crash/kill mid-write. The age guard
// ensures a temp belonging to a live concurrent writer is never deleted.
export async function sweepStaleActiveRunTempFiles(
	projectDir: string,
	options: { now?: number; olderThanMs?: number } = {},
): Promise<void> {
	const now = options.now ?? Date.now();
	const olderThanMs = options.olderThanMs ?? ACTIVE_RUN_TEMP_STALE_MS;
	let entries: string[];
	try {
		entries = await readdir(activeRunsDir(projectDir));
	} catch (error) {
		if (isMissingPathError(error)) return;
		throw error;
	}
	await Promise.all(
		entries
			.filter((entry) => entry.endsWith('.tmp'))
			.map(async (entry) => {
				const path = metadataPath(projectDir, ACTIVE_RUNS_DIR, entry);
				try {
					const info = await stat(path);
					if (now - info.mtimeMs <= olderThanMs) return;
					await rm(path, { force: true });
				} catch {
					// Ignore races with a concurrent writer or a temp removed by another sweep.
				}
			}),
	);
}

export async function removeCliActiveRunRecord(projectDir: string, id: string): Promise<void> {
	await rm(activeRunFilePath(projectDir, id), { force: true });
}

function staleCliRunRecord(record: CliActiveRunRecord, now: number): CliActiveRunRecord {
	return {
		...record,
		completedAt: now,
		durationMs: now - record.startedAt,
		exitCode: record.exitCode ?? 1,
		heartbeatAt: now,
		state: 'failed',
		stopReason: record.stopReason ?? 'heartbeat_stale',
		summary: record.summary ?? 'run heartbeat went stale before final summary',
	};
}

export async function readCliActiveRunRecords(
	projectDir: string,
	options: { includeCompleted?: boolean; now?: number; staleMs?: number } = {},
): Promise<CliActiveRunRecord[]> {
	const now = options.now ?? Date.now();
	const staleMs = options.staleMs ?? CLI_ACTIVE_RUN_STALE_MS;
	const includeCompleted = options.includeCompleted ?? false;
	let entries: string[];
	try {
		entries = await readdir(activeRunsDir(projectDir));
	} catch (error) {
		if (isMissingPathError(error)) return [];
		throw error;
	}

	const records: CliActiveRunRecord[] = [];
	for (const entry of entries) {
		if (!entry.endsWith('.json')) continue;
		try {
			const parsed = JSON.parse(
				await readFile(metadataPath(projectDir, ACTIVE_RUNS_DIR, entry), 'utf8'),
			) as unknown;
			const record = parseCliActiveRunRecord(parsed);
			if (!record) continue;
			if (isCliRunTerminal(record)) {
				if (includeCompleted && now - record.heartbeatAt <= COMPLETED_RUN_TTL_MS) {
					records.push(record);
				}
				continue;
			}
			// A run that can't write its heartbeat is still running while its own process is there.
			const stale =
				now - record.heartbeatAt > staleMs &&
				(await runProcessLiveness(record.pid, record.pidStartId)) !== 'alive';
			if (stale) {
				if (includeCompleted && now - record.heartbeatAt <= COMPLETED_RUN_TTL_MS) {
					records.push(staleCliRunRecord(record, now));
				}
				continue;
			}
			records.push(record);
		} catch {
			continue;
		}
	}
	return records.sort((a, b) => b.startedAt - a.startedAt);
}

/**
 * A run in this project that a pending project-wide stop request may still be meant for: a
 * non-terminal CLI record whose heartbeat is fresh, or stale with a process not proven gone.
 * Read from the run records, not the web's runs table, because a direct-CLI run has no row until
 * it ends; an `aidd --stop` aimed at it must not be erased by the next launch. Unknown liveness
 * counts as live: keeping a stale stop file costs one refused launch, erasing a live one costs a
 * run nobody can stop.
 * @returns The id of such a run, or null when none remains.
 */
export async function pendingStopTarget(projectDir: string): Promise<null | string> {
	const records = await readCliActiveRunRecords(projectDir, {
		staleMs: Number.POSITIVE_INFINITY,
	});
	const now = Date.now();
	for (const record of records) {
		if (now - record.heartbeatAt <= CLI_ACTIVE_RUN_STALE_MS) return record.id;
		if ((await runProcessLiveness(record.pid, record.pidStartId)) !== 'dead') return record.id;
	}
	return null;
}
