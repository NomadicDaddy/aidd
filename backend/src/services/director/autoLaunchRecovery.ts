import { and, asc, eq, isNotNull } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';

import { directorCycles } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import { AUTO_LAUNCH_CLAIM_STALE_MS, resumableAutoLaunchCycleIds } from './autoLaunchDecision.ts';

/** The shortest wait before another pass, so a decision whose claim keeps failing can't spin. */
export const RETRY_FLOOR_MS = 60_000;

export interface AutoLaunchRecoveryDeps {
	/** The clock and timer are injectable so a test can move past a claim's expiry. */
	clearTimer?: (handle: unknown) => void;
	db: WebDatabase;
	/** Considers one cycle's suggestions; claims the decision before acting (runCycleAutoLaunch). */
	dispatch: (cycleId: string) => Promise<void>;
	now?: () => number;
	setTimer?: (callback: () => void, delayMs: number) => unknown;
}

/**
 * Finishes the auto-launch decisions a restart left open, and keeps finishing them while the panel
 * runs.
 *
 * A cycle that finished is not finished with: considering its suggestions is a separate step, and
 * its obligation is a column written in the cycle's own transaction. A pending decision is
 * dispatched at once. A processing one belongs to whoever claimed it until the claim goes stale, so
 * a restart moments after a claim found nothing eligible, and nothing ever looked again until the
 * next late restart (director-suggestion-auto-launch clause 14 and criterion 16). So every pass
 * also sets one timer for when the oldest live claim goes stale, and passes again then.
 *
 * Each dispatch re-enters runCycleAutoLaunch, which claims before acting, so a pass running beside
 * the ordinary post-persistence hook, or beside itself, dispatches each decision once. Cycles that
 * are finalized, completed while auto-launch was off, failed, or started by a person are never
 * listed. Disposal stops the timer and any pass not yet started.
 */
export class AutoLaunchRecovery {
	private disposed = false;
	private readonly deps: AutoLaunchRecoveryDeps;
	private timer: unknown;

	constructor(deps: AutoLaunchRecoveryDeps) {
		this.deps = deps;
	}

	/**
	 * Dispatches every decision owed now, then schedules the next pass for the oldest live claim.
	 * @returns How many decisions this pass dispatched.
	 */
	async run(): Promise<number> {
		if (this.disposed) return 0;
		const cycleIds = await resumableAutoLaunchCycleIds(this.deps.db, this.now());
		for (const cycleId of cycleIds) {
			if (this.disposed) break;
			// Sequential, and each failure is contained: one cycle whose dispatch throws must not
			// keep the rest from being considered.
			try {
				await this.deps.dispatch(cycleId);
			} catch (err) {
				webLogger.error({ cycleId, err }, 'Resuming director auto-launch failed');
			}
		}
		if (cycleIds.length > 0) {
			webLogger.info(
				{ count: cycleIds.length },
				'Resumed director auto-launch decision(s) left open',
			);
		}
		await this.scheduleNext();
		return cycleIds.length;
	}

	/** Stops the timer; a pass already running finishes its current dispatch and stops. */
	dispose(): void {
		this.disposed = true;
		this.cancelTimer();
	}

	private now(): number {
		return (this.deps.now ?? Date.now)();
	}

	private cancelTimer(): void {
		if (this.timer === undefined) return;
		(this.deps.clearTimer ?? ((handle) => clearTimeout(handle as Timer)))(this.timer);
		this.timer = undefined;
	}

	private async scheduleNext(): Promise<void> {
		this.cancelTimer();
		if (this.disposed) return;
		const claimedAt = await oldestLiveClaimAt(this.deps.db);
		if (claimedAt === undefined || this.disposed) return;
		// One millisecond past the stale boundary, which resumableAutoLaunchCycleIds compares strictly.
		// A claim already stale here survived this pass's dispatch (its claim write failed, and
		// runCycleAutoLaunch swallows that), so retry after a floor instead of at once, in a loop
		// (Morticia #46874).
		const delayMs = Math.max(
			RETRY_FLOOR_MS,
			claimedAt + AUTO_LAUNCH_CLAIM_STALE_MS + 1 - this.now(),
		);
		const fire = (): void => {
			this.timer = undefined;
			void this.run().catch((err: unknown) => {
				webLogger.error({ err }, 'Director auto-launch recovery pass failed');
			});
		};
		const setTimer =
			this.deps.setTimer ??
			((callback: () => void, ms: number) => {
				const handle = setTimeout(callback, ms);
				handle.unref();
				return handle;
			});
		this.timer = setTimer(fire, delayMs);
	}
}

/**
 * When the oldest automatic, completed cycle still processing its decision was claimed.
 * @param db - The web database.
 * @returns The claim time, or undefined when no decision is being processed.
 */
async function oldestLiveClaimAt(db: WebDatabase): Promise<number | undefined> {
	const rows = await db
		.select({ claimedAt: directorCycles.autoLaunchClaimedAt })
		.from(directorCycles)
		.where(
			and(
				eq(directorCycles.initiator, 'automatic'),
				eq(directorCycles.status, 'completed'),
				eq(directorCycles.autoLaunchState, 'processing'),
				isNotNull(directorCycles.autoLaunchClaimedAt),
			),
		)
		.orderBy(asc(directorCycles.autoLaunchClaimedAt))
		.limit(1);
	return rows[0]?.claimedAt ?? undefined;
}
