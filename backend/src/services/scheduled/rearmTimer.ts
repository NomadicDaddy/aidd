/** What a timer scheduler returns; the real setTimeout handle carries `unref`. */
export type ScheduledTimerHandle = { unref?: () => void };

export type ScheduleTimerFn = (callback: () => void, delayMs: number) => ScheduledTimerHandle;

export type CancelTimerFn = (handle: ScheduledTimerHandle) => void;

export interface ScheduledTaskRuntimeOptions {
	/** Cancels a pending re-arm timer. Defaults to global clearTimeout. */
	cancelTimer?: CancelTimerFn;
	/** Installs the runtime's single re-arm timer. Defaults to global setTimeout. */
	scheduleTimer?: ScheduleTimerFn;
}

/**
 * The scheduler's one timer slot.
 *
 * The runtime arms exactly one timer at a time — the next tick, whether computed from the schedule
 * or from the error floor after a failed re-arm read. Clearing before installing keeps a late
 * re-arm from stranding an earlier handle behind the slot, and clear() cancels whatever is
 * installed. The scheduler and canceller are injectable so tests fire timers by hand instead of
 * waiting real seconds for a 15-second retry floor.
 */
export class RearmTimer {
	private readonly cancel: CancelTimerFn;
	private readonly onFire: () => void;
	private readonly schedule: ScheduleTimerFn;
	private timer: null | ScheduledTimerHandle = null;

	constructor(
		onFire: () => void,
		schedule: ScheduleTimerFn = (callback, delayMs) => setTimeout(callback, delayMs),
		cancel: CancelTimerFn = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
	) {
		this.onFire = onFire;
		this.schedule = schedule;
		this.cancel = cancel;
	}

	get pending(): boolean {
		return this.timer !== null;
	}

	install(delayMs: number): void {
		this.clear();
		this.timer = this.schedule(() => {
			this.timer = null;
			this.onFire();
		}, delayMs);
		this.timer.unref?.();
	}

	clear(): void {
		if (this.timer) this.cancel(this.timer);
		this.timer = null;
	}
}
