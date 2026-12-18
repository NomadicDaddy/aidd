import type { DbCommands } from '../../db/commands.ts';

import { webLogger } from '../../logger.ts';

// The in-process half of telemetry coverage (db/commands/telemetryCoverage.ts holds the stored
// boundary). A launch whose invocation row failed to record is a gap: it is published here before
// the boundary write is awaited, so the running panel never reports coverage across it even if
// that write fails too. A graceful shutdown drains every recording in flight and closes the
// session only when no gap is left pending; otherwise the next boot moves the boundary.
export class TelemetryCoverage {
	private readonly commands: DbCommands;
	private readonly inFlight = new Set<Promise<unknown>>();
	private readonly now: () => number;
	private pendingGapAt: null | number = null;
	private unknown = false;

	constructor(commands: DbCommands, now: () => number = Date.now) {
		this.commands = commands;
		this.now = now;
	}

	/**
	 * Report the boundary the API may expose: null while coverage is unknown, otherwise the later
	 * of the stored boundary and any gap not yet persisted.
	 * @param stored The boundary read from the database, or null when none is recorded.
	 * @returns The boundary to report, or null.
	 */
	coveredSince(stored: null | number): null | number {
		if (this.unknown || stored === null) return null;
		return this.pendingGapAt === null ? stored : Math.max(stored, this.pendingGapAt);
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
	 * At graceful shutdown, after the listener has stopped: drain recordings, persist any gap, and
	 * close the session only when nothing is left pending.
	 */
	async sealAtShutdown(): Promise<void> {
		while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight]);
		await this.flushPending();
		if (this.pendingGapAt !== null || this.unknown) return;
		try {
			await this.commands.closeTelemetrySession({});
		} catch (err) {
			webLogger.warn({ err }, 'telemetry session close failed; the next boot moves coverage');
		}
	}

	/**
	 * Track one recording so a shutdown drains it before sealing.
	 * @param work The recording.
	 * @returns The recording's result.
	 */
	async track<T>(work: Promise<T>): Promise<T> {
		this.inFlight.add(work);
		try {
			return await work;
		} finally {
			this.inFlight.delete(work);
		}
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
}
