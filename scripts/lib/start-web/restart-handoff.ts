import {
	runProcessLiveness,
	type RunProcessLiveness,
} from 'aidd-shared/metadata/active-runs/liveness';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
	claimRestartSignal,
	isRestartId,
	RESTART_SIGNAL_PREFIX,
	type RestartRequester,
	restartSignalPath,
} from '../../../backend/src/restartSignal.ts';
import { resolveReleasePort, type StartWebOptions } from './args.ts';

export interface HandoffTiming {
	intervalMs: number;
	timeoutMs: number;
}

type Liveness = (pid: number, startId: null | string) => Promise<RunProcessLiveness>;

function errorCode(err: unknown): string {
	return err instanceof Error && 'code' in err ? String(err.code) : String(err);
}

/** Only `dead` lets a start go on; a liveness read that fails proves nothing. */
async function isGone(requester: RestartRequester, liveness: Liveness): Promise<boolean> {
	try {
		return (await liveness(requester.pid, requester.startId)) === 'dead';
	} catch {
		return false;
	}
}

async function waitUntilGone(
	requester: RestartRequester,
	timing: HandoffTiming,
	liveness: Liveness,
): Promise<boolean> {
	const deadline = Date.now() + timing.timeoutMs;
	while (Date.now() < deadline) {
		if (await isGone(requester, liveness)) return true;
		await Bun.sleep(timing.intervalMs);
	}
	return false;
}

/**
 * After the wait ran out: withdraw the signal in one step. If the backend claimed it first it is
 * already stopping, so it gets one more wait; otherwise it never saw the signal and keeps serving.
 */
async function withdrawOrWait(
	signal: string,
	requester: RestartRequester,
	timing: HandoffTiming,
	liveness: Liveness,
): Promise<null | string> {
	const seconds = timing.timeoutMs / 1000;
	const claim = claimRestartSignal(signal);
	if (claim === 'claimed') {
		return `the restarting panel (pid ${requester.pid}) did not take the signal within ${seconds}s; it was withdrawn and that panel keeps serving`;
	}
	if (claim !== 'absent') {
		const what =
			claim === 'not-a-file' ? 'is not a plain file' : `could not be read (${claim.error})`;
		return `the restart signal ${what}; the restarting panel (pid ${requester.pid}) may still stop`;
	}
	if (await waitUntilGone(requester, timing, liveness)) return null;
	return `the restarting panel (pid ${requester.pid}) took the signal but did not stop within ${2 * seconds}s; if it stops later no panel is left running`;
}

/**
 * The panel restart's stop step, run after any frontend build. Creates the restart's signal file,
 * which only the backend that issued the id watches for, then waits for that process (pid and
 * start id) to be gone. Nothing is sent to any port, so whatever address the panel is bound to it
 * is reached, and a different listener on the port is never touched. Resolves to null when the
 * requester is gone, otherwise why not.
 */
export async function handOverFromRestartingBackend(
	logsDir: string,
	requester: RestartRequester,
	timing: HandoffTiming,
	liveness: Liveness = runProcessLiveness,
): Promise<null | string> {
	if (await isGone(requester, liveness)) return null;
	const signal = restartSignalPath(logsDir, requester.id);
	try {
		writeFileSync(signal, `${requester.id}\n`, { encoding: 'utf8', flag: 'wx' });
	} catch (err) {
		return `could not signal the restarting panel (${errorCode(err)}); nothing was stopped`;
	}
	if (await waitUntilGone(requester, timing, liveness)) return null;
	return withdrawOrWait(signal, requester, timing, liveness);
}

/**
 * Removes restart signals left by a start:web that died between creating one and its backend
 * taking it. Runs under the start lock, before this start creates its own; returns the ones it
 * could not remove.
 */
export function clearLeftoverRestartSignals(logsDir: string): string[] {
	const names = readdirSync(logsDir).filter((name) => {
		if (!name.startsWith(RESTART_SIGNAL_PREFIX) || !name.endsWith('.go')) return false;
		return isRestartId(name.slice(RESTART_SIGNAL_PREFIX.length, -'.go'.length));
	});
	return names.filter((name) => {
		const claim = claimRestartSignal(join(logsDir, name));
		return claim !== 'claimed' && claim !== 'absent';
	});
}

export interface StopOldDeps {
	handOver: (requester: RestartRequester) => Promise<null | string>;
	/** Runs stop:web; true when the start may go on. */
	runStopWeb: () => boolean;
	waitReleased: (port: number) => Promise<boolean>;
}

/**
 * Stops the backend this start replaces, after any frontend build; false when it is still there.
 * The panel restart signals the backend that asked for it. `--wait-for-release` only waits for the
 * port, stopping nothing. Otherwise stop:web stops the panel on the port.
 */
export async function stopOldBackend(
	options: StartWebOptions,
	port: number,
	deps: StopOldDeps,
): Promise<boolean> {
	if (options.restartFrom !== null) {
		const why = await deps.handOver(options.restartFrom);
		if (why !== null) console.error(`start:web: ${why}`);
		return why === null;
	}
	const releasePort = resolveReleasePort(options, port);
	if (options.waitForRelease) {
		console.log(`Waiting for existing aidd web listener on port ${releasePort} to stop...`);
		if (await deps.waitReleased(releasePort)) return true;
		console.error(`Existing backend did not release port ${releasePort}`);
		return false;
	}
	return deps.runStopWeb();
}
