import { resolveReleasePort, type StartWebOptions } from './args.ts';
import { waitForPortReleased } from './readiness.ts';

const HANDOFF_PATH = '/api/v1/admin/restart-handoff';

/** How the listener on the port answered the handoff. */
export type HandoffAnswer = 'accepted' | 'refused' | 'unreachable';

/**
 * Posts the restart's id to the listener on `port`. Only the backend that issued the id accepts
 * it; any other listener refuses, or has no such route, and keeps running.
 */
export async function postRestartHandoff(port: number, handoffId: string): Promise<HandoffAnswer> {
	try {
		const response = await fetch(`http://127.0.0.1:${port}${HANDOFF_PATH}`, {
			body: JSON.stringify({ handoffId }),
			headers: { 'content-type': 'application/json' },
			method: 'POST',
			signal: AbortSignal.timeout(3_000),
		});
		return response.status === 202 ? 'accepted' : 'refused';
	} catch {
		return 'unreachable';
	}
}

export interface HandoffTiming {
	intervalMs: number;
	timeoutMs: number;
}

/**
 * The panel restart's stop step (`--restart-handoff <id>`), run after any frontend build. The
 * backend that asked for the restart stops when given its id, and the port is waited on. A
 * listener that refuses the id is not the restarting backend, so nothing is stopped and the start
 * is refused. A port with no listener is free already. Resolves to null when the port is free,
 * otherwise why not.
 */
export async function handOverFromRestartingBackend(
	port: number,
	handoffId: string,
	timing: HandoffTiming,
	post: typeof postRestartHandoff = postRestartHandoff,
): Promise<null | string> {
	const answer = await post(port, handoffId);
	if (answer === 'refused') {
		return `the listener on port ${port} is not the panel that asked for this restart; nothing was stopped`;
	}
	if (await waitForPortReleased(port, timing.intervalMs, timing.timeoutMs)) return null;
	const seconds = timing.timeoutMs / 1000;
	if (answer === 'accepted') {
		return `the restarting panel did not release port ${port} within ${seconds}s`;
	}
	return `port ${port} is held by a listener that did not answer the handoff`;
}

export interface StopOldDeps {
	handOver: (port: number, handoffId: string) => Promise<null | string>;
	/** Runs stop:web; true when the start may go on. */
	runStopWeb: () => boolean;
	waitReleased: (port: number) => Promise<boolean>;
}

/**
 * Stops the backend this start replaces, after any frontend build; false when it is still there.
 * The panel restart hands over by id. `--wait-for-release` only waits for the port, stopping
 * nothing. Otherwise stop:web stops the panel on the port.
 */
export async function stopOldBackend(
	options: StartWebOptions,
	port: number,
	deps: StopOldDeps,
): Promise<boolean> {
	const releasePort = resolveReleasePort(options, port);
	if (options.restartHandoff !== null) {
		const why = await deps.handOver(releasePort, options.restartHandoff);
		if (why !== null) console.error(`start:web: ${why}`);
		return why === null;
	}
	if (options.waitForRelease) {
		console.log(`Waiting for existing aidd web listener on port ${releasePort} to stop...`);
		if (await deps.waitReleased(releasePort)) return true;
		console.error(`Existing backend did not release port ${releasePort}`);
		return false;
	}
	return deps.runStopWeb();
}
