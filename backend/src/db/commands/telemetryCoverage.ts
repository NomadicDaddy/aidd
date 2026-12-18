import { and, eq, gte, inArray, lt, type SQL } from 'drizzle-orm';

import type { LocalTransaction } from './types.ts';

import { invocationEvents, runs, settings } from '../schema.ts';

// Telemetry coverage: the instant from which recorded invocation history is known to be
// complete. Every path that deletes invocation rows, and every launch whose row failed to record,
// moves it forward past the newest `startedAt` it could have lost, so "covered since T" means no
// invocation that started at or after T is missing. It never moves back. Reports read it to tell
// a real zero from missing history.

/** Settings key holding the coverage boundary, epoch ms as a JSON number. */
export const TELEMETRY_COVERED_SINCE_KEY = 'telemetry.coveredSince';

/**
 * Settings key present while a panel process runs. Boot sets it; a graceful shutdown removes it
 * only when no gap is pending. Finding it at boot means the last process ended without that
 * proof, so the boundary moves to boot time before anything reads it.
 */
export const TELEMETRY_SESSION_OPEN_KEY = 'telemetry.sessionOpen';

const PRUNABLE_INVOCATION_STATUSES = ['completed', 'failed', 'killed', 'stopped'];

export interface TelemetryCoverageAdvanceArgs {
	now: number;
	/** The boundary to move to, when it is later than the stored one. */
	to: number;
}

export interface TelemetryCoverageRecoveryArgs {
	now: number;
}

export interface InvocationHistoryPruneArgs {
	cutoff: number;
	now: number;
}

export interface ResourceUsageSnapshotArgs {
	now: number;
	resourceType?: string | undefined;
	windowMs?: number | undefined;
}

/** The raw columns the usage aggregation reads, one per invocation. */
export interface UsageEventRow {
	durationMs: null | number;
	parentInvocationId: null | string;
	resourceId: string;
	resourceName: string;
	resourceType: string;
	runExitCode: null | number;
	runStatus: null | string;
	runStopReason: null | string;
	runSummary: null | string;
	startedAt: number;
	status: string;
}

export interface ResourceUsageSnapshot {
	/** The stored boundary, or null when none is recorded. */
	coveredSince: null | number;
	rows: UsageEventRow[];
	/** The lower bound applied to `startedAt`, or null when no window was asked for. */
	windowStart: null | number;
}

function readCoveredSince(tx: LocalTransaction): null | number {
	const row = tx
		.select({ value: settings.value })
		.from(settings)
		.where(eq(settings.key, TELEMETRY_COVERED_SINCE_KEY))
		.get();
	if (!row) return null;
	const parsed: unknown = JSON.parse(row.value);
	return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
}

function writeSetting(tx: LocalTransaction, key: string, value: string, now: number): void {
	tx.insert(settings)
		.values({ key, updatedAt: now, value })
		.onConflictDoUpdate({ set: { updatedAt: now, value }, target: settings.key })
		.run();
}

/**
 * Move the boundary to `to` when that is later than the stored one; never move it back.
 * @param tx The open transaction.
 * @param to The candidate boundary, epoch ms.
 * @param now The write time.
 * @returns The boundary after the write.
 */
function advanceCoveredSince(tx: LocalTransaction, to: number, now: number): number {
	const current = readCoveredSince(tx);
	const candidate = Math.ceil(to);
	if (current !== null && current >= candidate) return current;
	writeSetting(tx, TELEMETRY_COVERED_SINCE_KEY, String(candidate), now);
	return candidate;
}

/**
 * Move the boundary strictly past the newest `startedAt` a delete removed, and at least to
 * `floor`. A delete that removed nothing leaves it alone.
 * @param tx The open transaction.
 * @param removed The `startedAt` of every row the delete removed.
 * @param floor The earliest boundary to accept, such as the delete's own time.
 * @param now The write time.
 */
export function advancePastRemoved(
	tx: LocalTransaction,
	removed: { startedAt: number }[],
	floor: number,
	now: number,
): void {
	if (removed.length === 0) return;
	// A loop, not Math.max(...rows): a year's prune can remove more rows than a call takes arguments.
	let newest = -Infinity;
	for (const row of removed) if (row.startedAt > newest) newest = row.startedAt;
	advanceCoveredSince(tx, Math.max(floor, newest + 1), now);
}

/**
 * Command: move the boundary forward after a launch whose row failed to record.
 * @param tx The open transaction.
 * @param args The candidate boundary and write time.
 * @returns The boundary after the write.
 */
export function advanceTelemetryCoverage(
	tx: LocalTransaction,
	args: TelemetryCoverageAdvanceArgs,
): number {
	return advanceCoveredSince(tx, args.to, args.now);
}

/**
 * Command, at boot and before coverage is exposed: seed the boundary when absent, move it to
 * boot time when the last process left the session open, then open this session. One
 * transaction, so recovery and the open marker commit together.
 * @param tx The open transaction.
 * @param args The boot time.
 * @returns The boundary after recovery.
 */
export function recoverTelemetryCoverage(
	tx: LocalTransaction,
	args: TelemetryCoverageRecoveryArgs,
): number {
	const sessionLeftOpen = tx
		.select({ key: settings.key })
		.from(settings)
		.where(eq(settings.key, TELEMETRY_SESSION_OPEN_KEY))
		.get();
	const stored = readCoveredSince(tx);
	const covered =
		stored === null || sessionLeftOpen ? advanceCoveredSince(tx, args.now, args.now) : stored;
	writeSetting(tx, TELEMETRY_SESSION_OPEN_KEY, 'true', args.now);
	return covered;
}

/**
 * Command, at graceful shutdown once recording has drained with no gap pending: close the
 * session, so the next boot trusts the boundary.
 * @param tx The open transaction.
 */
export function closeTelemetrySession(tx: LocalTransaction): void {
	tx.delete(settings).where(eq(settings.key, TELEMETRY_SESSION_OPEN_KEY)).run();
}

/**
 * Command: delete terminal invocation rows that completed before `cutoff`, and move the boundary
 * past the newest `startedAt` removed, in one transaction.
 * @param tx The open transaction.
 * @param args The retention cutoff and write time.
 * @returns How many rows were removed.
 */
export function pruneInvocationHistory(
	tx: LocalTransaction,
	args: InvocationHistoryPruneArgs,
): number {
	const removed = tx
		.delete(invocationEvents)
		.where(
			and(
				lt(invocationEvents.completedAt, args.cutoff),
				inArray(invocationEvents.status, PRUNABLE_INVOCATION_STATUSES),
			),
		)
		.returning({ startedAt: invocationEvents.startedAt })
		.all();
	advancePastRemoved(tx, removed, 0, args.now);
	return removed.length;
}

/**
 * Command: read the invocation rows for usage counts and the coverage boundary in one read
 * transaction, so no purge or prune can land between them.
 * @param tx The open transaction.
 * @param args The window and resource-type filters, and the server time the window ends at.
 * @returns The rows, the stored boundary, and the window start applied.
 */
export function readResourceUsageSnapshot(
	tx: LocalTransaction,
	args: ResourceUsageSnapshotArgs,
): ResourceUsageSnapshot {
	const windowStart = args.windowMs === undefined ? null : args.now - args.windowMs;
	const filters: SQL[] = [];
	if (windowStart !== null) filters.push(gte(invocationEvents.startedAt, windowStart));
	if (args.resourceType !== undefined) {
		filters.push(eq(invocationEvents.resourceType, args.resourceType));
	}
	const rows = tx
		.select({
			durationMs: invocationEvents.durationMs,
			parentInvocationId: invocationEvents.parentInvocationId,
			resourceId: invocationEvents.resourceId,
			resourceName: invocationEvents.resourceName,
			resourceType: invocationEvents.resourceType,
			runExitCode: runs.exitCode,
			runStatus: runs.status,
			runStopReason: runs.stopReason,
			runSummary: runs.summary,
			startedAt: invocationEvents.startedAt,
			status: invocationEvents.status,
		})
		.from(invocationEvents)
		.leftJoin(runs, eq(invocationEvents.runId, runs.id))
		.where(filters.length > 0 ? and(...filters) : undefined)
		.all();
	return { coveredSince: readCoveredSince(tx), rows, windowStart };
}
