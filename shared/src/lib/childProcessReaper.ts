import {
	type ChildProcessReaperOptions,
	type ReapDiagnostic,
	type ReapVictim,
} from './childReaperOptions.ts';
import { TableProbe } from './childReaperProbe.ts';
import { resolveProtectedPids } from './childReaperProtection.ts';
import { OwnedProcesses } from './childReaperTracking.ts';
import { holdChild, openProcess, type OpenProcess } from './processHold.ts';
import { type StopDeps, stopOwned, systemStopDeps } from './processStop.ts';
import { type RecordedProcess } from './processSurvivors.ts';
import { listProcessTable, readProcessAncestry } from './processTable.ts';

export { type ChildProcessReaperOptions, type ReapDiagnostic } from './childReaperOptions.ts';

/**
 * Tracks the processes an agent backend starts during an iteration, so that what it leaves running
 * can be stopped afterwards: a step that starts a dev server and exits without stopping it leaves
 * that server holding its port, and later starts then fail with "address in use". Ending the
 * backend does not cover it (a Windows breakaway leaves the job object; a detached POSIX grandchild
 * leaves the process group).
 *
 * A process joins only on evidence that it belongs (processOwnership.ts), and only what joined is
 * ever stopped. Whatever can't be proven is left running.
 */
export class ChildProcessReaper {
	private readonly activityDelayMs: number;
	private activityTimer: ReturnType<typeof setTimeout> | undefined;
	private readonly intervalMs: number;
	/** Current cadence; starts dense and backs off toward intervalMs. See scheduleNext. */
	private nextIntervalMs: number;
	private readonly onReap: ((diagnostic: ReapDiagnostic) => void) | undefined;
	private readonly open: OpenProcess;
	private readonly owned: OwnedProcesses;
	/** Pids the caller declared load-bearing; joined with our own ancestry at reap time. */
	private readonly protectedPids: readonly number[];
	private readonly readAncestry: NonNullable<ChildProcessReaperOptions['readAncestry']>;
	private rootPid: number | undefined;
	/** Settles once the root is proven ours, or not; everything else waits for it. */
	private rootVerified: Promise<boolean> = Promise.resolve(false);
	private readonly stopDeps: StopDeps;
	private stopped = false;
	private readonly tables: TableProbe;
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(options: ChildProcessReaperOptions = {}) {
		this.activityDelayMs = options.activityDelayMs ?? 2_000;
		this.intervalMs = options.intervalMs ?? 10_000;
		this.nextIntervalMs = Math.min(options.initialIntervalMs ?? 500, this.intervalMs);
		this.onReap = options.onReap;
		this.open = options.open ?? openProcess;
		this.owned = new OwnedProcesses(this.open);
		this.protectedPids = options.protectedPids ?? [];
		this.readAncestry = options.readAncestry ?? readProcessAncestry;
		const listTable = options.listTable ?? listProcessTable;
		this.tables = new TableProbe(listTable);
		const report = options.report ?? systemStopDeps.report;
		this.stopDeps = { listTable, open: this.open, report };
	}

	/**
	 * Start tracking a child this process just started. Idempotent; the first one wins.
	 *
	 * On Windows the child is held before this returns, so one that starts a server and exits at
	 * once still vouches for it.
	 */
	attach(rootPid: number): void {
		if (this.rootPid !== undefined || this.stopped) return;
		this.rootPid = rootPid;
		this.rootVerified = this.holdRoot(rootPid);
		void this.snapshot();
		this.scheduleNext();
	}

	private async holdRoot(rootPid: number): Promise<boolean> {
		const root = await holdChild(rootPid, this.open);
		if (root === null) return false;
		this.owned.add(root);
		return true;
	}

	/**
	 * Nudge a near-term snapshot. Called on agent tool activity: dev servers spawn through
	 * short-lived intermediate shells (bash -> bun start -> server), and a shell links its server to
	 * the run only if it was itself seen alive, so sampling right after a tool call catches chains
	 * the periodic cadence would miss.
	 */
	noteActivity(): void {
		if (this.rootPid === undefined || this.stopped || this.activityTimer !== undefined) return;
		this.activityTimer = setTimeout(() => {
			this.activityTimer = undefined;
			void this.snapshot();
		}, this.activityDelayMs);
		this.activityTimer.unref();
	}

	/**
	 * Stop everything proven to belong to the run that is still running, the root included. Takes a
	 * final reading first so a short iteration still finds what it left. When that reading fails,
	 * the processes already held are still known for certain, and only those are stopped.
	 * @returns The leftover processes that were stopped, without the root.
	 */
	async reap(): Promise<number[]> {
		this.stopTimers();
		const { rootPid } = this;
		if (rootPid === undefined) return [];
		try {
			const verified = await this.rootVerified;
			// Forced: a reading begun before the backend exited can miss what it started last.
			const tableRead = verified && (await this.read(true));
			const victims = verified ? await this.stopOwnedProcesses(rootPid) : [];
			this.onReap?.({ decided: tableRead, victims });
			return victims.map(({ pid }) => pid);
		} finally {
			this.owned.close();
		}
	}

	private async stopOwnedProcesses(rootPid: number): Promise<ReapVictim[]> {
		const spared = await resolveProtectedPids({
			extraPids: this.protectedPids,
			readAncestry: this.readAncestry,
		});
		const { stopped } = await stopOwned(this.owned.current(), { deps: this.stopDeps, spared });
		return stopped
			.filter(({ pid }) => pid !== rootPid)
			.map(({ name, pid, ppid = 0 }) => ({
				pid,
				ppid,
				...(name === undefined ? {} : { image: name }),
			}));
	}

	/** Read the process table and add what it proves to belong. */
	async snapshot(): Promise<void> {
		if (await this.rootVerified) await this.read(false);
	}

	/** One reading, folded in. False when the table couldn't be read. */
	private async read(force: boolean): Promise<boolean> {
		this.owned.noteExits();
		const reading = await this.tables.probe(force).catch(() => null);
		if (reading === null) return false;
		await this.owned.extend(reading.rows, reading.startedAt);
		return true;
	}

	/** Stop tracking without stopping any process. */
	stop(): void {
		this.stopTimers();
		this.owned.close();
	}

	private stopTimers(): void {
		this.stopped = true;
		if (this.timer !== undefined) clearTimeout(this.timer);
		if (this.activityTimer !== undefined) clearTimeout(this.activityTimer);
		this.timer = undefined;
		this.activityTimer = undefined;
	}

	/** The root and everything proven to descend from it, as first seen, for findSurvivors. */
	trackedProcesses(): RecordedProcess[] {
		if (this.rootPid === undefined) return [];
		const recorded = this.owned.recorded();
		return recorded.length > 0 ? recorded : [{ pid: this.rootPid }];
	}

	/** Pids proven to descend from the root (test observability). */
	trackedPids(): number[] {
		return this.owned
			.recorded()
			.map(({ pid }) => pid)
			.filter((pid) => pid !== this.rootPid);
	}

	/**
	 * Sample densely at first, then back off to the steady cadence.
	 *
	 * A leaked server is linked to the run only through the shell or start script that spawned it,
	 * which often lives for a second or two. Miss that and nothing later proves whose the server is,
	 * so it is left running. A flat 10s cadence would lose that race routinely; the table is cheap
	 * enough (Toolhelp on Windows, /proc elsewhere) to read every half-second early on, and a long
	 * iteration still settles to the steady cadence.
	 */
	private scheduleNext(): void {
		if (this.stopped) return;
		const delay = this.nextIntervalMs;
		this.nextIntervalMs = Math.min(this.intervalMs, Math.round(delay * 1.5));
		this.timer = setTimeout(() => {
			void this.snapshot().finally(() => {
				this.scheduleNext();
			});
		}, delay);
		this.timer.unref();
	}
}
