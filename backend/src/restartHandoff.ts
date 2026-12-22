import { randomUUID } from 'node:crypto';

import { startRestartSupervisor } from './startHelpers.ts';

/** Spawns start:web with `--restart-handoff <id>`; false when it could not be started. */
export type SpawnRestartSupervisor = (
	rootDir: string,
	port: number,
	reason: string,
	handoffId: string,
) => boolean;

export interface RestartHandoff {
	/**
	 * Stops this backend for the restart that holds `handoffId`, and only for an id this backend
	 * issued. A start:web that finds another listener on the port gets false and stops nothing.
	 */
	completeRestartHandoff: (handoffId: string) => boolean;
	/** Starts the restart; this backend keeps serving until start:web completes the handoff. */
	requestRestart: (reason: string) => boolean;
}

/**
 * The panel's restart: start:web builds any stale frontend while this backend keeps serving, then
 * asks it to stop with the id this backend gave it. A refused build never asks, so the panel stays
 * up; a different listener that took the port meanwhile does not know the id and is never stopped
 * (scripts/lib/start-web/restart-handoff.ts).
 */
export function createRestartHandoff(
	rootDir: string,
	port: number,
	shutdown: (reason: string) => void,
	spawn: SpawnRestartSupervisor = startRestartSupervisor,
): RestartHandoff {
	const issued = new Map<string, string>();
	return {
		completeRestartHandoff: (handoffId) => {
			const reason = issued.get(handoffId);
			if (reason === undefined) return false;
			issued.clear();
			shutdown(`${reason}-restart`);
			return true;
		},
		requestRestart: (reason) => {
			const handoffId = randomUUID();
			if (!spawn(rootDir, port, reason, handoffId)) return false;
			issued.set(handoffId, reason);
			return true;
		},
	};
}
