import type { DbCommands } from '../../db/commands.ts';

import { webLogger } from '../../logger.ts';

/** What a coverage read saw of recording when it began, so its answer can account for overlap. */
/** What a shutdown knows about quiescence when it seals. */
export interface SealConditions {
	/** Whether the listener stop resolved, rather than timing out or failing. */
	listenerStopped: boolean;
	/** Whether every producer that outlives the listener (pipeline executions) is idle. */
	producersIdle: () => boolean;
}

export interface CoverageReadMark {
	inFlight: number;
	recordingsStarted: number;
}

// The in-process half of telemetry coverage (db/commands/telemetryCoverage.ts holds the stored
// boundary). A launch whose invocation row failed to record is a gap: the process remembers the
// latest gap for its whole life, so a read never trusts a stored boundary older than one it has
// seen, however its snapshot interleaves with the gap's write. A read that overlapped a recording
// still settling reports coverage from its own read time. A shutdown closes the session only when
// no producer can still record: the listener stopped cleanly, every producer that outlives it is
// idle, every recording drained, no gap is left unpersisted, and nothing arrived once sealing
// began. Otherwise the sentinel stays open and the next boot moves the boundary.
export class TelemetryCoverage {
	private arrivedWhileSealing = false;
	private readonly commands: DbCommands;
	private highestGapAt: null | number = null;
	private readonly inFlight = new Set<Promise<unknown>>();
	private readonly now: () => number;
	private pendingGapAt: null | number = null;
	private recordingsStarted = 0;
	private sealing = false;
	private unknown = false;

	constructor(commands: DbCommands, now: () => number = Date.now) {
		this.commands = commands;
		this.now = now;
	}

	/**
	 * Mark the start of a coverage read; pass the mark to `coveredSince` with the read's result.
	 * @returns The recording state the read began with.
	 */
	beginRead(): CoverageReadMark {
		return { inFlight: this.inFlight.size, recordingsStarted: this.recordingsStarted };
	}

	/**
	 * Report the boundary the API may expose for one read: null while coverage is unknown,
	 * otherwise the later of the stored boundary and every gap this process has noted, and no
	 * earlier than the read itself when a recording was settling at any point during it.
	 * @param stored The boundary the read's snapshot returned, or null when none is recorded.
	 * @param mark What `beginRead` returned before the snapshot.
	 * @param readAt The time the snapshot was taken at.
	 * @returns The boundary to report, or null.
	 */
	coveredSince(stored: null | number, mark: CoverageReadMark, readAt: number): null | number {
		if (this.unknown || stored === null) return null;
		const known = this.highestGapAt === null ? stored : Math.max(stored, this.highestGapAt);
		const overlapped =
			mark.inFlight > 0 ||
			this.inFlight.size > 0 ||
			this.recordingsStarted !== mark.recordingsStarted;
		return overlapped ? Math.max(known, readAt) : known;
	}

	/** Persist any pending gap, as the next successful recording does. */
	async flushPending(): Promise<void> {
		if (this.pendingGapAt !== null) await this.persist(this.pendingGapAt);
	}

	/**
	 * Record a gap for a launch whose invocation row was lost, strictly after its start.
	 * @param lostStartedAt The lost row's `startedAt`.
	 */
	async noteGap(lostStartedAt: number): Promise<void> {
		const gap = Math.max(this.now(), lostStartedAt + 1);
		this.highestGapAt = this.highestGapAt === null ? gap : Math.max(this.highestGapAt, gap);
		this.pendingGapAt = this.pendingGapAt === null ? gap : Math.max(this.pendingGapAt, gap);
		await this.persist(gap);
	}

	/**
	 * At boot, before coverage is exposed: recover the stored boundary and open the session. If
	 * that fails, coverage stays unknown for this process.
	 */
	async recoverAtBoot(): Promise<void> {
		try {
			await this.commands.recoverTelemetryCoverage({ now: this.now() });
		} catch (err) {
			this.unknown = true;
			webLogger.error({ err }, 'telemetry coverage recovery failed; coverage stays unknown');
		}
	}

	/**
	 * At shutdown, after the listener stop: drain recordings, persist any gap, and close the
	 * session only when no producer can still record. A recording that arrives while the close is
	 * written anyway (a producer the conditions missed) reopens the session as a backstop.
	 * @param conditions What the shutdown knows about quiescence.
	 */
	async sealAtShutdown(conditions: SealConditions): Promise<void> {
		this.sealing = true;
		while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight]);
		await this.flushPending();
		if (!this.mayClose(conditions)) return;
		try {
			await this.commands.closeTelemetrySession({});
		} catch (err) {
			webLogger.warn({ err }, 'telemetry session close failed; the next boot moves coverage');
			return;
		}
		if (this.arrivedWhileSealing) await this.reopen();
	}

	/**
	 * Track one recording so a read can tell it overlapped and a shutdown drains it.
	 * @param work The recording.
	 * @returns The recording's result.
	 */
	async track<T>(work: Promise<T>): Promise<T> {
		this.recordingsStarted += 1;
		if (this.sealing) this.arrivedWhileSealing = true;
		this.inFlight.add(work);
		try {
			return await work;
		} finally {
			this.inFlight.delete(work);
		}
	}

	private mayClose(conditions: SealConditions): boolean {
		const producersIdle = conditions.producersIdle();
		const { listenerStopped } = conditions;
		if (listenerStopped && producersIdle && !this.arrivedWhileSealing) {
			return this.pendingGapAt === null && !this.unknown;
		}
		webLogger.warn(
			{ arrivedWhileSealing: this.arrivedWhileSealing, listenerStopped, producersIdle },
			'shutdown not quiescent; the telemetry session stays open, so the next boot moves coverage',
		);
		return false;
	}

	private async persist(gap: number): Promise<void> {
		try {
			await this.commands.advanceTelemetryCoverage({ now: this.now(), to: gap });
			// Clear only the gap this write persisted; a newer one stays pending.
			if (this.pendingGapAt === gap) this.pendingGapAt = null;
		} catch (err) {
			webLogger.error({ err, gap }, 'telemetry coverage gap not persisted; it stays pending');
		}
	}

	private async reopen(): Promise<void> {
		try {
			// With the session closed and a boundary stored, recovery only reopens the session.
			await this.commands.recoverTelemetryCoverage({ now: this.now() });
		} catch (err) {
			webLogger.error({ err }, 'telemetry session reopen failed after a late recording');
		}
	}
}
