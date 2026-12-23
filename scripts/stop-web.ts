import { parseArgs as parseAiddArgs } from 'aidd-shared/args/index';
import { resolveConfig } from 'aidd-shared/config';
import { isProcessPossiblyAlive } from 'aidd-shared/lib/processLiveness';
import { Database } from 'bun:sqlite';
import { join, resolve } from 'node:path';

import { forceStopAllowed, parseStopWebArgs } from './lib/stop-web/args.ts';
import {
	type ActiveRunPortPin,
	findOrphanedSocketPids,
	findPidsOnPort,
	type PidFileStop,
	reportOrphanedSocket,
	stopPidFileProcess,
	waitForPortReleased,
} from './lib/stop-web/process-control.ts';

export { forceStopAllowed, parseStopWebArgs } from './lib/stop-web/args.ts';
export { parseNetstatListeningPids } from './lib/stop-web/process-control.ts';

/**
 * Stop the aidd web control panel.
 *
 * This is intentionally scoped to the web listener. It does not write the
 * orchestration `.aidd/.stop` sentinel used by CLI runs.
 */
const repoRoot = resolve(import.meta.dirname, '..');
const logsDir = join(repoRoot, 'logs');
const defaultDataDir = join(repoRoot, 'data');

async function resolveWebPort(portOverride: null | number): Promise<number> {
	if (portOverride !== null) return portOverride;
	const config = await resolveConfig(parseAiddArgs(['--web']), { baseDir: repoRoot });
	if (!config.web) {
		throw new Error('web config is not available');
	}
	return config.web.port;
}

/** Loopback path that triggers the backend's own graceful shutdown handler. */
const GRACEFUL_SHUTDOWN_PATH = '/api/v1/admin/shutdown';

/**
 * Ask the running backend to shut itself down gracefully. This is the preferred
 * path on every platform: the backend closes its own listener via app.stop(true),
 * so the socket is released cleanly. Crucially on Windows it avoids taskkill /F,
 * which delivers no catchable signal and leaves an orphaned port binding.
 *
 * Loopback callers are exempt from the bearer-token guard, so no token is needed.
 * Returns true only if the backend accepted the request (2xx).
 */
async function requestGracefulShutdown(port: number): Promise<boolean> {
	try {
		const response = await fetch(`http://127.0.0.1:${port}${GRACEFUL_SHUTDOWN_PATH}`, {
			method: 'POST',
			signal: AbortSignal.timeout(3_000),
		});
		return response.ok;
	} catch {
		// No listener, connection refused, or a build predating this endpoint —
		// fall through to the kill path.
		return false;
	}
}

export function listLiveRunningRuns(dataDir = defaultDataDir): ActiveRunPortPin[] {
	let db: Database | null = null;
	try {
		db = new Database(join(dataDir, 'aidd-panel.db'), { readonly: true });
		const rows = db
			.query(
				`select id, pid, project_path as projectPath
				 from runs
				 where status = 'running' and pid is not null
				 order by started_at desc`,
			)
			.all() as { id: string; pid: number; projectPath: string }[];
		return rows.filter((row) => Number.isInteger(row.pid) && isProcessPossiblyAlive(row.pid));
	} catch {
		return [];
	} finally {
		db?.close();
	}
}

export interface StopWebResult {
	/** What became of the backend recorded in logs/backend.pid. */
	backend: PidFileStop;
	/** Dead PIDs the OS still attributes to the port (orphaned socket only). */
	orphanedPids: number[];
	/**
	 * True if the port is still bound after our attempts but every PID reported
	 * for it no longer exists — an orphaned/ghost socket left by an
	 * ungracefully-terminated server. There is no process to kill in this case.
	 */
	orphanedSocket: boolean;
	/**
	 * Live PIDs still holding the port that are not the recorded backend. They are reported, not
	 * killed: a PID the OS attributes to an orphaned binding can by now belong to any process.
	 */
	unrecognizedPids: number[];
}

/** Force path: stops only the recorded backend (see stopPidFileProcess), then reports the port. */
async function stopWeb(port: number): Promise<StopWebResult> {
	const backend = await stopPidFileProcess(logsDir, port);
	if (backend !== 'none') await waitForPortReleased(port, 5_000);
	const remaining = findPidsOnPort(port)
		.map(Number)
		.filter((pid) => pid !== process.pid);
	const orphanedPids = remaining.filter((pid) => !isProcessPossiblyAlive(pid));
	const unrecognizedPids = remaining.filter((pid) => isProcessPossiblyAlive(pid));
	const orphanedSocket = remaining.length > 0 && orphanedPids.length === remaining.length;
	return { backend, orphanedPids, orphanedSocket, unrecognizedPids };
}

export async function runStopWeb(argv: string[]): Promise<number> {
	try {
		const options = parseStopWebArgs(argv);
		const port = await resolveWebPort(options.port);
		console.log(`Stopping aidd web control panel on port ${port}...`);
		// Pre-flight: a port already held only by dead PID(s) is an orphaned binding.
		// Neither graceful shutdown nor a kill can free it (no live process exists), so
		// report it immediately rather than timing out a shutdown POST against a dead
		// socket and surfacing later as an opaque "unhealthy after start".
		const preflightOrphan = findOrphanedSocketPids(port);
		if (preflightOrphan) {
			reportOrphanedSocket(port, preflightOrphan, listLiveRunningRuns());
			return 2;
		}
		// Prefer the backend's own graceful shutdown: it closes its listener cleanly
		// and releases the port, avoiding the orphaned-socket binding that taskkill /F
		// leaves behind on Windows. Only escalate to killing if it doesn't comply.
		if (await requestGracefulShutdown(port)) {
			console.log('   Requested graceful shutdown; waiting for the listener to close...');
			// Allow more than the backend's own shutdown timeout (SHUTDOWN_TIMEOUT_MS).
			if (await waitForPortReleased(port, 8_000)) {
				console.log('aidd web control panel stopped (graceful).');
				return 0;
			}
			console.log('   Graceful shutdown did not release the port in time; escalating.');
		}
		const remaining = findPidsOnPort(port)
			.map(Number)
			.filter((pid) => pid !== process.pid);
		if (remaining.length === 0) {
			console.log(`No aidd web listener found on port ${port}.`);
			return 0;
		}
		const remainingOrphanedPids = remaining.filter((pid) => !isProcessPossiblyAlive(pid));
		if (remainingOrphanedPids.length === remaining.length) {
			reportOrphanedSocket(port, remainingOrphanedPids, listLiveRunningRuns());
			return 2;
		}
		if (!forceStopAllowed(options)) {
			console.log(
				'   Graceful shutdown did not complete. Refusing to force-kill aidd on Windows by default.',
			);
			console.log('   Re-run with `bun run stop:web -- --force` to end it outright.');
			return 2;
		}
		const { backend, orphanedPids, orphanedSocket, unrecognizedPids } = await stopWeb(port);
		if (orphanedSocket) {
			reportOrphanedSocket(port, orphanedPids, listLiveRunningRuns());
			return 2;
		}
		if (unrecognizedPids.length > 0) {
			console.log(
				`   Port ${port} is held by PID(s) ${unrecognizedPids.join(', ')}, which are not the backend recorded in logs/backend.pid. Not killing them; stop them yourself if they are yours.`,
			);
			return 2;
		}
		// Already said why; the port may be free while something it started still runs.
		if (backend === 'unconfirmed') return 2;
		if (backend === 'stopped') {
			console.log('aidd web control panel stopped.');
		} else {
			console.log(`No aidd web listener found on port ${port}.`);
		}
		return 0;
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		console.error(`Error: ${message}`);
		return 1;
	}
}

if (import.meta.main) {
	process.exit(await runStopWeb(process.argv.slice(2)));
}
