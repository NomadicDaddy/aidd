import { ownProcessStartId } from 'aidd-shared/metadata/active-runs/liveness';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { webLogger } from './logger.ts';
import { claimRestartSignal, type RestartRequester, restartSignalPath } from './restartSignal.ts';
import { startRestartSupervisor } from './startHelpers.ts';

/** Spawns start:web naming this backend as the requester; false when it could not be started. */
export type SpawnRestartSupervisor = (
	rootDir: string,
	reason: string,
	requester: RestartRequester,
) => boolean;

export interface RestartHandoffOptions {
	/** How long to keep watching for a restart's signal: a refused start never sends one. */
	giveUpMs?: number;
	now?: () => number;
	pollMs?: number;
	/** This process's start id; read from the process table when omitted. */
	startId?: null | string;
	startSupervisor?: SpawnRestartSupervisor;
}

export interface RestartHandoff {
	/** Starts the restart; this backend keeps serving until start:web signals it to stop. */
	requestRestart: (reason: string) => boolean;
}

const POLL_MS = 250;
const GIVE_UP_MS = 15 * 60_000;

/**
 * Claims the signal (one unlink, so a withdrawal by start:web either wins or finds it gone).
 * `stop` only when the claim is ours; `give-up` for something at the path that is not a plain
 * file; `wait` while there is none or it could not be read. An unreadable signal is logged once
 * per restart, not on every poll.
 */
function takeSignal(signal: string, reported: Set<string>): 'give-up' | 'stop' | 'wait' {
	const claim = claimRestartSignal(signal);
	if (claim === 'claimed') return 'stop';
	if (claim === 'absent') return 'wait';
	if (claim === 'not-a-file') {
		webLogger.warn({ signal }, 'restart signal is not a plain file; restart not completed');
		return 'give-up';
	}
	if (!reported.has(signal)) {
		reported.add(signal);
		webLogger.warn({ code: claim.error, signal }, 'could not read the restart signal');
	}
	return 'wait';
}

/**
 * The panel's restart. start:web is told this backend's pid, start id and a fresh restart id, and
 * builds any stale frontend while this backend keeps serving. Once it is ready it creates the
 * restart's signal file (restartSignal.ts); this backend stops when that appears, and start:web
 * waits for this process to be gone. A refused build sends no signal, so the panel stays up, and
 * no listener on any address is ever asked to stop (scripts/lib/start-web/restart-handoff.ts).
 */
export async function createRestartHandoff(
	rootDir: string,
	shutdown: (reason: string) => void,
	options: RestartHandoffOptions = {},
): Promise<RestartHandoff> {
	const startSupervisor = options.startSupervisor ?? startRestartSupervisor;
	const startId = options.startId === undefined ? await ownProcessStartId() : options.startId;
	const now = options.now ?? Date.now;
	let stopping = false;
	const reported = new Set<string>();

	/** True when the wait is over: this backend is stopping, or the signal cannot be used. */
	function tick(signal: string, reason: string): boolean {
		const outcome = takeSignal(signal, reported);
		if (outcome === 'stop') {
			stopping = true;
			shutdown(`${reason}-restart`);
		}
		return outcome !== 'wait';
	}

	function watch(id: string, reason: string): void {
		const signal = restartSignalPath(join(rootDir, 'logs'), id);
		const giveUpAt = now() + (options.giveUpMs ?? GIVE_UP_MS);
		const timer = setInterval(() => {
			if (!stopping && now() <= giveUpAt && !tick(signal, reason)) return;
			clearInterval(timer);
			reported.delete(signal);
		}, options.pollMs ?? POLL_MS);
		timer.unref();
	}

	return {
		requestRestart: (reason) => {
			const id = randomUUID();
			if (!startSupervisor(rootDir, reason, { id, pid: process.pid, startId })) return false;
			watch(id, reason);
			return true;
		},
	};
}
