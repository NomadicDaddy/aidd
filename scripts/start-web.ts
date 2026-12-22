import { parseArgs as parseAiddArgs } from 'aidd-shared/args/index';
import { resolveConfig } from 'aidd-shared/config';
import { buildAiddScriptEnv } from 'aidd-shared/subprocess-env';
/**
 * Start the aidd web control panel as a detached background process.
 *
 * Spawning detached (like spernakit's start.ts) ensures the backend process
 * owns its own lifecycle. When stop-web.ts sends the graceful shutdown request
 * (POST /admin/shutdown), the backend calls app.stop(true) and releases its TCP
 * socket cleanly. This prevents the orphaned socket binding that occurs when a
 * non-detached child is killed without a catchable signal on Windows.
 *
 * Output is redirected to log files in logs/, bounded by lib/start-web/log-rotation.ts, which
 * runs at startup while both files are still closed. The backend writes its
 * own PID file (logs/backend.pid) after binding the port, which stop-web.ts
 * consumes for shutdown.
 *
 * Before the old backend stops, a stale or missing frontend/dist is rebuilt beside it, and a
 * failed build leaves the running panel as it was (lib/start-web/frontend-build.ts). Every start
 * that builds or refuses adds a line to logs/start-web.log; a start with nothing to build adds none.
 */
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { parseStartWebArgs, type StartWebOptions } from './lib/start-web/args.ts';
import {
	defaultChangedSince,
	defaultEvaluate,
	retainStartLine,
	runFrontendBuild,
	runStartSteps,
} from './lib/start-web/frontend-build.ts';
import { rotateBackendLogs } from './lib/start-web/log-rotation.ts';
import {
	awaitSpawnedBackend,
	type BackendReadiness,
	waitForPortReleased,
} from './lib/start-web/readiness.ts';
import {
	clearLeftoverRestartSignals,
	handOverFromRestartingBackend,
	stopOldBackend,
} from './lib/start-web/restart-handoff.ts';
import { acquireStartLock } from './lib/start-web/start-lock.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const logsDir = join(repoRoot, 'logs');
const PORT_READY_TIMEOUT_MS = 30_000;
const PORT_PROBE_INTERVAL_MS = 500;
const PORT_RELEASE_TIMEOUT_MS = 30_000;
const HANDOFF_TIMING = { intervalMs: PORT_PROBE_INTERVAL_MS, timeoutMs: PORT_RELEASE_TIMEOUT_MS };

async function resolveWebPort(): Promise<number> {
	const config = await resolveConfig(parseAiddArgs(['--web']), { baseDir: repoRoot });
	if (!config.web) {
		throw new Error('web config is not available');
	}
	return config.web.port;
}

function openLogFd(filename: string): number {
	return openSync(join(logsDir, filename), 'a');
}

export function createBackendSpawnOptions(stdoutFd: number, stderrFd: number) {
	return {
		cwd: resolve(repoRoot, 'backend'),
		detached: true,
		stderr: stderrFd,
		stdin: 'ignore' as const,
		stdout: stdoutFd,
		windowsHide: true,
	};
}

export function createBackendForegroundSpawnOptions() {
	return {
		cwd: resolve(repoRoot, 'backend'),
		stderr: 'inherit' as const,
		stdin: 'inherit' as const,
		stdout: 'inherit' as const,
		windowsHide: true,
	};
}

function awaitOwnBackend(
	proc: { exited: Promise<null | number>; pid: number },
	port: number,
): Promise<BackendReadiness> {
	return awaitSpawnedBackend(proc, port, logsDir, PORT_READY_TIMEOUT_MS, PORT_PROBE_INTERVAL_MS);
}

/** stop:web exits 2 when it refused or could not finish; a null exit means it was killed. */
export function stopBlocksStart(exitCode: null | number): boolean {
	return exitCode !== 0;
}

async function runForegroundBackend(port: number, onReady: () => void): Promise<number> {
	const proc = Bun.spawn([process.execPath, 'src/app.ts'], createBackendForegroundSpawnOptions());
	if (!proc.pid) {
		console.error('Failed to spawn backend process');
		return 1;
	}
	const stopBackendGracefully = (): void => {
		Bun.spawnSync([process.execPath, 'run', 'stop:web'], {
			cwd: repoRoot,
			// stop:web has no use for the panel's provider key.
			env: buildAiddScriptEnv(),
			stderr: 'inherit',
			stdout: 'inherit',
			windowsHide: true,
		});
	};
	process.once('SIGINT', stopBackendGracefully);
	process.once('SIGTERM', stopBackendGracefully);
	try {
		console.log(`aidd web control panel starting on port ${port}...`);
		const startup = await awaitOwnBackend(proc, port);
		if (startup === 'exited') return (await proc.exited) ?? 1;
		if (startup === 'timeout') {
			console.error(`Backend failed to start within ${PORT_READY_TIMEOUT_MS / 1000}s`);
			stopBackendGracefully();
			return 1;
		}
		onReady();
		console.log(`aidd web control panel running at http://127.0.0.1:${port}`);
		console.log('   Foreground logs streaming in this terminal');
		console.log('   Stop: Ctrl+C or bun run stop:web from another terminal');
		return (await proc.exited) ?? 0;
	} finally {
		process.removeListener('SIGINT', stopBackendGracefully);
		process.removeListener('SIGTERM', stopBackendGracefully);
	}
}

/** Runs stop:web against the configured port; false when the old backend may still be there. */
function runStopWeb(): boolean {
	const stopResult = Bun.spawnSync([process.execPath, 'run', 'stop:web'], {
		cwd: repoRoot,
		// stop:web has no use for the panel's provider key.
		env: buildAiddScriptEnv(),
		stderr: 'inherit',
		stdout: 'inherit',
		windowsHide: true,
	});
	if (!stopBlocksStart(stopResult.exitCode)) return true;
	// Starting anyway would race the old backend for the port, and the readiness probe could
	// report the old process as the new one.
	console.error('Failed to stop existing backend; not starting a second one');
	return false;
}

/**
 * Brings the frontend up to date and replaces the running backend; the caller holds the start
 * lock. The build runs while the old backend still serves (lib/start-web/frontend-build.ts).
 */
function startWithLock(
	options: StartWebOptions,
	port: number,
	releaseLock: () => void,
): Promise<number> {
	return runStartSteps(repoRoot, logsDir, {
		build: runFrontendBuild(repoRoot, logsDir, buildAiddScriptEnv()),
		changedSince: defaultChangedSince,
		evaluate: defaultEvaluate,
		start: () =>
			options.foreground ? runForegroundBackend(port, releaseLock) : runDetachedBackend(port),
		stopOld: () =>
			stopOldBackend(options, port, {
				handOver: (requester) =>
					handOverFromRestartingBackend(logsDir, requester, HANDOFF_TIMING),
				runStopWeb,
				waitReleased: (releasePort) =>
					waitForPortReleased(
						releasePort,
						PORT_PROBE_INTERVAL_MS,
						PORT_RELEASE_TIMEOUT_MS,
					),
			}),
	});
}

async function main(argv: string[]): Promise<number> {
	const options = parseStartWebArgs(argv);
	const port = await resolveWebPort();
	if (!existsSync(logsDir)) {
		mkdirSync(logsDir, { recursive: true });
	}
	// One start at a time, held until the new backend is ready (lib/start-web/start-lock.ts).
	const lock = await acquireStartLock(join(logsDir, 'start-web.lock'));
	if (lock.kind === 'held') {
		retainStartLine(logsDir, `refused: ${lock.reason}`);
		return 1;
	}
	try {
		for (const name of clearLeftoverRestartSignals(logsDir)) {
			retainStartLine(logsDir, `could not remove the leftover restart signal logs/${name}`);
		}
		return await startWithLock(options, port, lock.release);
	} finally {
		lock.release();
	}
}

/** Spawns the detached backend and waits until it is the one serving the port. */
async function runDetachedBackend(port: number): Promise<number> {
	// Rotate before the descriptors exist. Once the detached backend holds them open, Windows
	// refuses to rename the files out from under it.
	for (const result of rotateBackendLogs(logsDir)) {
		if (result.outcome === 'rotated') {
			console.log(`   Rotated ${result.file}`);
		} else if (result.outcome === 'failed') {
			console.error(`   Could not rotate ${result.file}: ${result.reason}`);
		}
	}

	const stdoutFd = openLogFd('backend.log');
	const stderrFd = openLogFd('backend.error.log');

	// Bun.spawn (not node:child_process.spawn) so the backend never inherits a listen
	// socket from this launcher's parent in the restart chain — see appLauncher/launcher.ts
	// for the full Windows rationale. Detached lifetime comes from unref().
	const proc = Bun.spawn(
		[process.execPath, 'src/app.ts'],
		createBackendSpawnOptions(stdoutFd, stderrFd),
	);

	proc.unref();
	closeSync(stdoutFd);
	closeSync(stderrFd);

	if (!proc.pid) {
		console.error('Failed to spawn backend process');
		return 1;
	}

	console.log(`aidd web control panel starting on port ${port}...`);

	const startup = await awaitOwnBackend(proc, port);
	if (startup === 'exited') {
		console.error('Backend exited before it was ready');
		console.error(`Check logs at ${logsDir}/backend.error.log`);
		return 1;
	}
	if (startup === 'timeout') {
		console.error(`Backend failed to start within ${PORT_READY_TIMEOUT_MS / 1000}s`);
		console.error(`Check logs at ${logsDir}/backend.error.log`);
		return 1;
	}

	console.log(`aidd web control panel running at http://127.0.0.1:${port}`);
	console.log(`   Logs: ${logsDir}/`);
	console.log(`   Stop: bun run stop:web`);

	return 0;
}

if (import.meta.main) {
	process.exit(await main(process.argv.slice(2)));
}
