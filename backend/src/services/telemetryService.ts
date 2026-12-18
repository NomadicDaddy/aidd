import type { WebDatabase } from '../db/client.ts';
import type { DbCommands } from '../db/commands.ts';
import type {
	BackendUsageRow,
	InvocationRecord,
	OutputTimeseriesPoint,
	ProjectCostRow,
	RecordCompletionInput,
	RecordStartInput,
	ResourceCoverageUsage,
	ResourceDetail,
	ResourceUsageRow,
	TelemetryResourceType,
	TimeseriesPoint,
} from './telemetry/types.ts';

import { aggregateResourceUsage, getTimeseries, getTopUsed } from './telemetry/aggregation.ts';
import { TelemetryCoverage } from './telemetry/coverage.ts';
import { GapJournal } from './telemetry/gapJournal.ts';
import { getOutputTimeseries } from './telemetry/outputTimeseries.ts';
import {
	reconcileInvocationFromRun,
	reconcileStaleInvocations,
	recordCompletionByInvocationId,
	recordCompletionBySessionId,
	recordStart,
} from './telemetry/persistence.ts';
import { getProjectCosts } from './telemetry/projectCost.ts';
import { findSessionRootInvocationId, listInvocations } from './telemetry/queries.ts';
import { getBackendUsage, getResourceDetail } from './telemetry/resourceDetail.ts';

export type {
	BackendUsageRow,
	InvocationRecord,
	OutputTimeseriesPoint,
	ProjectCostRow,
	RecordCompletionInput,
	RecordStartInput,
	ResourceCoverageUsage,
	ResourceDetail,
	ResourceUsageRow,
	TelemetryResourceType,
	TimeseriesPoint,
} from './telemetry/types.ts';

export class TelemetryService {
	private readonly db: WebDatabase;
	private readonly commands: DbCommands;

	private readonly coverage: TelemetryCoverage;

	/**
	 * Telemetry over the web database, with coverage that journals what the database can't hold.
	 * @param input The database, and the gap journal's path beside it in the web data folder.
	 * @param input.commands The database commands.
	 * @param input.db The database.
	 * @param input.journalPath Where gaps the database can't hold are journaled.
	 */
	constructor(input: { commands: DbCommands; db: WebDatabase; journalPath: string }) {
		this.db = input.db;
		this.commands = input.commands;
		this.coverage = new TelemetryCoverage(input.commands, new GapJournal(input.journalPath));
	}

	/** At boot, before the panel listens: recover the coverage boundary and open the session. */
	async recoverCoverage(): Promise<void> {
		await this.coverage.recoverAtBoot();
	}

	/**
	 * At shutdown, after the listener stop and with pipeline admission closed: drain recording,
	 * bounded, then seal the session if nothing is still recording. A producer that outlives the
	 * seal journals each recording's intent first.
	 * @param listenerStopped Whether the listener stop resolved, rather than timing out or failing.
	 * @param timeoutMs The longest to wait.
	 */
	async sealCoverage(listenerStopped: boolean, timeoutMs: number): Promise<void> {
		await this.coverage.sealAtShutdown({ listenerStopped, timeoutMs });
	}

	async recordStart(input: RecordStartInput): Promise<string | undefined> {
		return this.coverage.track(input.startedAt, () => this.recordStartCovered(input));
	}

	/**
	 * Usage per resource with the coverage boundary and the window start applied, read in one
	 * snapshot, so a caller can tell a real zero from missing history.
	 * @param input The resource type and window to count.
	 * @param input.resourceType Only this resource type, or every type when absent.
	 * @param input.windowMs Only launches that started within this many milliseconds of now.
	 * @returns The usage rows, the boundary to trust, and the window start.
	 */
	async getResourceCoverage(input: {
		resourceType?: TelemetryResourceType | undefined;
		windowMs?: number | undefined;
	}): Promise<ResourceCoverageUsage> {
		const mark = this.coverage.beginRead();
		const now = Date.now();
		const snapshot = await this.commands.readResourceUsageSnapshot({ ...input, now });
		return {
			coveredSince: this.coverage.coveredSince(snapshot.coveredSince, mark, now),
			resources: aggregateResourceUsage(snapshot.rows),
			windowStart: snapshot.windowStart,
		};
	}

	private async recordStartCovered(input: RecordStartInput): Promise<string | undefined> {
		const id = await recordStart(this.db, input);
		if (id === undefined) {
			await this.coverage.noteGap(input.startedAt);
			return undefined;
		}
		await this.coverage.flushPending();
		// Close the fast-run race for every run-backed launch (direct /runs, skill, recipe
		// step): a run can terminalize before its invocation row is inserted, leaving the terminal-
		// transition sync nothing to update and the row stuck 'running' until startup. Re-sync from
		// the runs row now — a guarded no-op while the run is still running.
		if (input.runId !== undefined) {
			await reconcileInvocationFromRun(this.commands, input.runId);
		}
		return id;
	}

	async reconcileInvocationFromRun(runId: string): Promise<void> {
		await reconcileInvocationFromRun(this.commands, runId);
	}

	async recordCompletionByInvocationId(
		invocationId: string,
		input: RecordCompletionInput,
	): Promise<void> {
		await recordCompletionByInvocationId(this.db, invocationId, input);
	}

	async recordCompletionBySessionId(
		sessionId: string,
		input: RecordCompletionInput,
	): Promise<void> {
		await recordCompletionBySessionId(this.db, sessionId, input);
	}

	async getTopUsed(input: {
		limit: number;
		resourceType?: TelemetryResourceType | undefined;
		windowMs?: number | undefined;
	}): Promise<ResourceUsageRow[]> {
		return getTopUsed(this.db, input);
	}

	async getTimeseries(input: {
		bucket: 'day' | 'hour';
		resourceType?: TelemetryResourceType | undefined;
		windowMs?: number | undefined;
	}): Promise<TimeseriesPoint[]> {
		return getTimeseries(this.db, input);
	}

	async getProjectCosts(input?: {
		resourceType?: TelemetryResourceType | undefined;
		windowMs?: number | undefined;
	}): Promise<ProjectCostRow[]> {
		return getProjectCosts(this.db, input);
	}

	async getOutputTimeseries(input: {
		bucket: 'day' | 'hour';
		windowMs?: number | undefined;
	}): Promise<OutputTimeseriesPoint[]> {
		return getOutputTimeseries(this.db, input);
	}

	async listInvocations(input: {
		limit: number;
		resourceId?: string | undefined;
		resourceType?: TelemetryResourceType | undefined;
		windowMs?: number | undefined;
	}): Promise<InvocationRecord[]> {
		return listInvocations(this.db, input);
	}

	async findSessionRootInvocationId(sessionId: string): Promise<string | undefined> {
		return findSessionRootInvocationId(this.db, sessionId);
	}

	async getBackendUsage(input?: {
		resourceId?: string | undefined;
		resourceType?: TelemetryResourceType | undefined;
		windowMs?: number | undefined;
	}): Promise<BackendUsageRow[]> {
		return getBackendUsage(this.db, input);
	}

	async getResourceDetail(
		resourceType: TelemetryResourceType,
		resourceId: string,
	): Promise<null | ResourceDetail> {
		return getResourceDetail(this.db, resourceType, resourceId);
	}

	async reconcileStaleInvocations(): Promise<number> {
		return reconcileStaleInvocations(this.commands);
	}
}
