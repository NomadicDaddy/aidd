import type { DbCommands } from '../../db/commands.ts';
import type { GapJournal, JournalRead } from './gapJournal.ts';

import { webLogger } from '../../logger.ts';

/** What a shutdown knows about quiescence when it seals. */
export interface SealConditions {
	/** Whether the listener stop resolved, rather than timing out or failing. */
	listenerStopped: boolean;
	/** The longest to wait for recordings still in flight. */
	timeoutMs: number;
}

/** What a coverage read saw of recording when it began, so its answer can account for overlap. */
export interface CoverageReadMark {
	inFlight: number;
	recordingsStarted: number;
}

// The in-process half of telemetry coverage (db/commands/telemetryCoverage.ts holds the stored
// boundary). A launch whose invocation row failed to record is a gap: the process remembers the
// latest gap for its whole life, so a read never trusts a stored boundary older than one it has
// seen, however its snapshot interleaves with the gap's write. A read that overlapped a recording
// still settling reports coverage from its own read time. At shutdown the session sentinel is
// deleted once, as the last write, and only after a clean listener stop, with every recording
// drained in time, no recording started since, and no gap left unpersisted. On any doubt it stays
// open, and the next boot moves the boundary. What the database can't hold goes to the gap
// journal (gapJournal.ts): a gap whose marker write failed, and, from just before the seal's
// delete, every recording's intent, so a producer that outlives the seal can't lose a row unseen.
// Boot applies the journal; every read also applies the live journal, which fences this process
// against an old one still appending.
export class TelemetryCoverage {
	private readonly commands: DbCommands;
	private highestGapAt: null | number = null;
	private readonly inFlight = new Set<Promise<unknown>>();
	private readonly journal: GapJournal;
	private journaling = false;
	private readonly now: () => number;
	private pendingGapAt: null | number = null;
	private recordingsStarted = 0;
	private unknown = false;

	constructor(commands: DbCommands, journal: GapJournal, now: () => number = Date.now) {
		this.commands = commands;
		this.journal = journal;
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
	 * otherwise the latest of the stored boundary, every gap this process has noted and every gap
	 * in the live journal, and no earlier than the read itself when a recording was settling at
	 * any point during it or the live journal can't be trusted.
	 * @param stored The boundary the read's snapshot returned, or null when none is recorded.
	 * @param mark What `beginRead` returned before the snapshot.
	 * @param readAt The time the snapshot was taken at.
	 * @returns The boundary to report, or null.
	 */
	coveredSince(stored: null | number, mark: CoverageReadMark, readAt: number): null | number {
		if (this.unknown || stored === null) return null;
		const live = this.journal.readLive();
		const known = Math.max(stored, this.highestGapAt ?? stored, live.latest ?? stored);
		// An untrusted live journal reports from read time, as an overlapped read does.
		return live.corrupt || this.overlapped(mark) ? Math.max(known, readAt) : known;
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
	 * At boot, before coverage is exposed: claim the gap journal, recover the stored boundary and
	 * open the session, apply the journal, and only then delete what was claimed. If that fails,
	 * coverage stays unknown for this process and the claim is read again next boot.
	 */
	async recoverAtBoot(): Promise<void> {
		const claim = this.journal.claim();
		try {
			const now = this.now();
			await this.commands.recoverTelemetryCoverage({ now });
			const to = journalBoundary(claim.read, now);
			if (to !== null) await this.commands.advanceTelemetryCoverage({ now, to });
		} catch (err) {
			this.unknown = true;
			webLogger.error({ err }, 'telemetry coverage recovery failed; coverage stays unknown');
			return;
		}
		try {
			this.journal.release(claim.files);
		} catch (err) {
			webLogger.warn(
				{ err },
				'gap journal claim not deleted; the next boot applies it again',
			);
		}
	}

	/**
	 * At shutdown, after the listener stop and with pipeline admission closed: drain the
	 * recordings, persist any gap, and delete the session sentinel as the last write only when
	 * nothing is still recording. From just before that delete, every recording journals first.
	 * @param conditions What the shutdown knows about quiescence.
	 */
	async sealAtShutdown(conditions: SealConditions): Promise<void> {
		const recordingsDrained = await this.drainRecordings(conditions.timeoutMs);
		const startedByDrain = this.recordingsStarted;
		await this.flushPending();
		const closable = this.closable({
			coverageKnown: !this.unknown,
			gapsPersisted: this.pendingGapAt === null,
			listenerStopped: conditions.listenerStopped,
			noRecordingSinceDrain: this.recordingsStarted === startedByDrain,
			recordingsDrained,
		});
		if (!closable) return;
		// Synchronously before the delete is submitted, so no recording falls between the two.
		this.journaling = true;
		try {
			await this.commands.closeTelemetrySession({});
		} catch (err) {
			webLogger.warn({ err }, 'telemetry session close failed; the next boot moves coverage');
		}
	}

	/**
	 * Track one recording so a read can tell it overlapped and a shutdown drains it. Once the
	 * seal has begun its delete, the recording's intent is journaled before it starts.
	 * @param startedAt The launch's start, epoch ms.
	 * @param start Starts the recording.
	 * @returns The recording's result.
	 */
	async track<T>(startedAt: number, start: () => Promise<T>): Promise<T> {
		if (this.journaling) this.journalGap(Math.max(this.now(), startedAt + 1));
		const work = start();
		this.recordingsStarted += 1;
		this.inFlight.add(work);
		try {
			return await work;
		} finally {
			this.inFlight.delete(work);
		}
	}

	/**
	 * Whether a recording was settling at any point during the read the mark began.
	 * @param mark What `beginRead` returned.
	 * @returns True when the read overlapped a recording.
	 */
	private overlapped(mark: CoverageReadMark): boolean {
		return (
			mark.inFlight > 0 ||
			this.inFlight.size > 0 ||
			this.recordingsStarted !== mark.recordingsStarted
		);
	}

	private closable(conditions: Record<string, boolean>): boolean {
		const unmet = Object.keys(conditions).filter((name) => !conditions[name]);
		if (unmet.length === 0) return true;
		webLogger.warn({ unmet }, 'telemetry session stays open; the next boot moves coverage');
		return false;
	}

	private async drainRecordings(timeoutMs: number): Promise<boolean> {
		// Real time, not the injectable clock: this bounds a wait.
		const deadline = Date.now() + timeoutMs;
		while (this.inFlight.size > 0) {
			const remaining = deadline - Date.now();
			if (remaining <= 0) return false;
			await Promise.race([Promise.allSettled([...this.inFlight]), Bun.sleep(remaining)]);
		}
		return true;
	}

	private async persist(gap: number): Promise<void> {
		try {
			await this.commands.advanceTelemetryCoverage({ now: this.now(), to: gap });
			// Clear only the gap this write persisted; a newer one stays pending.
			if (this.pendingGapAt === gap) this.pendingGapAt = null;
		} catch (err) {
			webLogger.error({ err, gap }, 'telemetry coverage gap not persisted; journaling it');
			this.journalGap(gap);
		}
	}

	private journalGap(gap: number): void {
		try {
			this.journal.append(gap);
		} catch (err) {
			// The documented residual: both stores failed, so this gap is lost to coverage.
			webLogger.error(
				{ err, gap },
				'telemetry gap lost: neither database nor journal took it',
			);
		}
	}
}

/**
 * The boundary a boot's journal claim calls for: its latest gap, or boot time when any of it
 * could not be trusted.
 * @param read The claim's read.
 * @param now Boot time.
 * @returns The boundary, or null when the journal held nothing.
 */
function journalBoundary(read: JournalRead, now: number): null | number {
	if (read.corrupt) return Math.max(now, read.latest ?? now);
	return read.latest;
}
