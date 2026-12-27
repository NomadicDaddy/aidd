/**
 * Holding on to one process while deciding about it. Every stop aidd makes by process number goes
 * through here, except the Linux sub-reaper (subreaper.ts), which only ever stops its own children.
 *
 * On Windows a hold is an open handle, so the number can't pass to another process until it is
 * released. POSIX has no such handle here: a hold rereads the start time just before the signal,
 * so a process that ends between the two can still leave its number to another.
 */

import { openWindowsProcess } from './processHandleWin.ts';
import { isProcessPossiblyAlive, isUncollected } from './processLiveness.ts';
import { identityOf, type ProcessIdentity } from './processOwnership.ts';
import { startedNoEarlier, startTimeMs } from './processStart.ts';
import { readProcessEntry } from './processTable.ts';

/**
 * What one stop did. `gone`: it had already ended. `refused`: the system wouldn't let aidd stop it.
 * `changed`: the number now belongs to another process, which was left alone.
 */
export type StopOutcome = 'changed' | 'gone' | 'refused' | 'stopped';
export type StopSignal = 'SIGINT' | 'SIGKILL' | 'SIGTERM';

export interface HeldProcess {
	hasExited: () => boolean;
	readonly identity: ProcessIdentity;
	/** True when the number can't be reused until `release`. */
	readonly keepsNumber: boolean;
	/** Pauses exactly this process, and answers whether it did. Missing where the platform can't. */
	pause?: () => Promise<boolean>;
	release: () => void;
	/** Lets it run on after `pause`. */
	resume?: () => Promise<void>;
	/**
	 * Stops exactly the process that was held, whatever its number means by now. Windows has no
	 * polite signal for another process, so there every signal ends it.
	 */
	stop: (signal?: StopSignal) => Promise<StopOutcome>;
}

/** Takes hold of whatever process has this number now, or answers null when it can't tell. */
export type OpenProcess = (pid: number) => Promise<HeldProcess | null>;

/** Answers false to have the stop refused, as the system would, or throws to fail it. */
export type StopGuard = (identity: ProcessIdentity) => boolean;
let stopGuard: StopGuard | undefined;

/**
 * Runs a check before every real stop. The test preload installs one that throws, so a test that
 * forgot its fakes fails instead of stopping something on the machine.
 * @param guard The check, or undefined to remove it.
 * @returns The check it replaces.
 */
export function guardProcessStops(guard: StopGuard | undefined): StopGuard | undefined {
	const previous = stopGuard;
	stopGuard = guard;
	return previous;
}

function openOnWindows(pid: number): HeldProcess | null {
	const opened = openWindowsProcess(pid);
	if (opened === null) return null;
	const identity = { pid, ppid: opened.ppid, startId: opened.startId };
	return {
		hasExited: opened.hasExited,
		identity,
		keepsNumber: true,
		release: opened.release,
		stop: async () => {
			if (stopGuard?.(identity) === false) return 'refused';
			if (opened.hasExited()) return 'gone';
			if (opened.terminate()) return 'stopped';
			return opened.hasExited() ? 'gone' : 'refused';
		},
	};
}

/** Sends a signal, but only while the number still belongs to this process. */
async function signalPosix(
	{ pid, startId }: ProcessIdentity,
	signal: 'SIGCONT' | 'SIGSTOP' | StopSignal,
): Promise<StopOutcome> {
	const current = (await readProcessEntry(pid))?.startId;
	if (current !== startId) return isProcessPossiblyAlive(pid) ? 'changed' : 'gone';
	try {
		process.kill(pid, signal);
		return 'stopped';
	} catch {
		return isProcessPossiblyAlive(pid) ? 'refused' : 'gone';
	}
}

async function openOnPosix(pid: number): Promise<HeldProcess | null> {
	const identity = identityOf((await readProcessEntry(pid)) ?? undefined);
	if (identity === undefined) return null;
	return {
		hasExited: () => !isProcessPossiblyAlive(pid) || isUncollected(pid),
		identity,
		keepsNumber: false,
		pause: async () => {
			if (stopGuard?.(identity) === false) return false;
			return (await signalPosix(identity, 'SIGSTOP')) === 'stopped';
		},
		release: () => undefined,
		resume: async () => {
			await signalPosix(identity, 'SIGCONT');
		},
		stop: async (signal = 'SIGKILL') => {
			if (stopGuard?.(identity) === false) return 'refused';
			return await signalPosix(identity, signal);
		},
	};
}

/**
 * Takes hold of the process that has `pid` now. On Windows the handle is open before this first
 * yields, so a caller that knows the number is right when it calls keeps it right.
 * @param pid The process number.
 * @returns The held process, or null when there is none or its start time can't be read.
 */
export async function openProcess(pid: number): Promise<HeldProcess | null> {
	if (!Number.isInteger(pid) || pid <= 1) return null;
	return process.platform === 'win32' ? openOnWindows(pid) : await openOnPosix(pid);
}

/**
 * Takes hold of a process that was identified earlier.
 * @param identity The number and start time recorded for it.
 * @param open Opens a process by number.
 * @returns The held process, or null when it isn't there under that start time any more.
 */
export async function holdProcess(
	identity: ProcessIdentity,
	open: OpenProcess = openProcess,
): Promise<HeldProcess | null> {
	const held = await open(identity.pid);
	if (held === null || held.identity.startId === identity.startId) return held;
	held.release();
	return null;
}

/**
 * Takes hold of a child this process started. The number alone would do while the runtime still
 * has the child open, but not after it exits, so the process must also name this one as its parent
 * and have started after it did.
 * @param pid The child's number.
 * @param open Opens a process by number.
 * @returns The held child, or null when that number isn't a child of this process.
 */
export async function holdChild(
	pid: number,
	open: OpenProcess = openProcess,
): Promise<HeldProcess | null> {
	const child = await open(pid);
	if (child === null) return null;
	const self = await open(process.pid);
	self?.release();
	const isChild =
		child.identity.ppid === process.pid &&
		startedNoEarlier(self?.identity.startId, child.identity.startId);
	if (isChild) return child;
	child.release();
	return null;
}

/** How far a POSIX start time can read late: ticks and boot time are both rounded. */
const POSIX_START_SLACK_MS = 1000;

/**
 * The process that has held `pid` without a break since `sinceMs`.
 *
 * For a number written down earlier, by a launch row or a pid file. The process it named was
 * running when it was written, so if the one holding the number now had started by then, it is the
 * same process. One that started later was given the number afterwards.
 * @param pid The recorded number.
 * @param sinceMs When it was recorded, in Unix milliseconds.
 * @param open Opens a process by number.
 * @returns Its identity; `ended` when it is gone or its number now names a later process; or
 * `unknown` when a process has the number and nothing shows which one it is.
 */
export async function identifyRecorded(
	pid: number,
	sinceMs: number,
	open: OpenProcess = openProcess,
): Promise<'ended' | 'unknown' | ProcessIdentity> {
	const held = await open(pid);
	if (held === null) return isProcessPossiblyAlive(pid) ? 'unknown' : 'ended';
	held.release();
	const startedMs = startTimeMs(held.identity.startId);
	if (startedMs === undefined) return 'unknown';
	const slackMs = process.platform === 'win32' ? 0 : POSIX_START_SLACK_MS;
	return startedMs <= sinceMs + slackMs ? held.identity : 'ended';
}

/** As {@link identifyRecorded}, or null when it isn't proven to be the recorded process. */
export async function identifySince(
	pid: number,
	sinceMs: number,
	open: OpenProcess = openProcess,
): Promise<null | ProcessIdentity> {
	const recorded = await identifyRecorded(pid, sinceMs, open);
	return typeof recorded === 'string' ? null : recorded;
}
