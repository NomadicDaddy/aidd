/**
 * Configuration and reporting types for the child-process reaper.
 */

import type { OpenProcess } from './processHold.ts';
import type { StopDeps } from './processStop.ts';
import type { ProcessTableEntry, ProcessTableLister } from './processTable.ts';

/**
 * One process a reap stopped, with enough about it to audit the decision after the fact.
 *
 * A number alone tells a reader nothing: by the time anyone sees the line it is gone, and a reap
 * that stopped the wrong process reads exactly like one that stopped the right one. The name and
 * the parent are what make a mistake recognisable from the log.
 */
export interface ReapVictim {
	/** Executable name, when the platform's table reports one. */
	image?: string;
	pid: number;
	ppid: number;
}

/** What a reap decided, for the caller to log. */
export interface ReapDiagnostic {
	/**
	 * False when the reap could not see everything: the root was never proven ours, or the final
	 * process list couldn't be read. An empty victim list then says nothing about survivors.
	 */
	decided: boolean;
	/** The leftover processes that were stopped, in order. The root isn't one of them. */
	victims: ReapVictim[];
}

export interface ChildProcessReaperOptions {
	/** Delay between an activity nudge (agent tool call) and its snapshot. Default 2s. */
	activityDelayMs?: number;
	/** First snapshot cadence after attach, before the backoff widens it. Default 500ms. */
	initialIntervalMs?: number;
	/** Ceiling the snapshot cadence backs off to. Default 10s. */
	intervalMs?: number;
	/** Injectable for tests. Defaults to the real process table. */
	listTable?: ProcessTableLister;
	/** Reports what the reap did; the caller logs it. */
	onReap?: (diagnostic: ReapDiagnostic) => void;
	/** Injectable for tests. Defaults to opening the real process. */
	open?: OpenProcess;
	/**
	 * Pids that must survive the reap whatever the table says: the caller's launcher, and anything
	 * else whose death would take the run with it. This process and its ancestors are protected
	 * unconditionally; this is for the links an ancestry walk cannot be trusted to find.
	 */
	protectedPids?: readonly number[];
	/** Injectable for tests. Defaults to the real ancestry walk (one snapshot on Windows). */
	readAncestry?: (pid: number, maxHops: number) => Promise<ProcessTableEntry[]>;
	/** Injectable for tests. Defaults to one line per stop on stderr. */
	report?: StopDeps['report'];
}
