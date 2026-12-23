import { resolveProgramCommand } from 'aidd-shared/lib/executables';
import { identifyRecorded } from 'aidd-shared/lib/processHold';
import { type StopDeps, stopOwned, systemStopDeps } from 'aidd-shared/lib/processStop';
import { scrubSecrets } from 'aidd-shared/lib/secretScrubber';
import { buildProjectCommandEnv } from 'aidd-shared/subprocess-env';
import { closeSync, mkdtempSync, openSync, readSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { webLogger } from '../../logger.ts';
import { HttpError } from '../errors.ts';
import { type CommandArgs, commandLabel, isPidAlive } from './shared.ts';
import { readSpernakitPids } from './spernakitPidFiles.ts';

const SIGNAL_GRACE_MS = 5000;
/** How long a process the stop script ended may take to disappear. */
const EXIT_SETTLE_MS = 1000;
/** Bound on captured stdout/stderr kept in memory per launch command (tail only). */
const MAX_CAPTURE_BYTES = 64 * 1024;

export interface CommandResult {
	code: null | number;
	output: string;
	/** A name where the runtime knows one, otherwise the raw signal number. */
	signal: NodeJS.Signals | null | number;
}

/**
 * Spawn a launched app via Bun.spawn rather than node:child_process.spawn.
 *
 * This is load-bearing on Windows: node:child_process.spawn sets
 * bInheritHandles=TRUE and the web backend's Bun HTTP listen socket is an
 * inheritable handle, so a Node-spawned child inherits the control panel's port
 * binding. The launched app then pins that socket for its entire lifetime — after
 * aidd is killed/restarted the port stays bound to the dead PID and only a reboot
 * frees it. Bun.spawn restricts inherited handles to the configured stdio, so the
 * child never receives the listen socket. Detached lifetime comes from unref()
 * (the child outlives us on POSIX and Windows), matching run/launch.ts.
 * @param command
 * @param cwd
 * @returns The spawned Bun subprocess.
 */
export function spawnCommand(command: CommandArgs, cwd: string): ReturnType<typeof Bun.spawn> {
	// A bare program name resolves from PATH; a path is the project's own and runs as written.
	return Bun.spawn(resolveProgramCommand(command), {
		cwd,
		// The app's own start script: the operator's environment without the panel's credentials.
		env: buildProjectCommandEnv(),
		stderr: 'ignore',
		stdin: 'ignore',
		stdout: 'ignore',
		windowsHide: true,
	});
}

/**
 * Last `max` non-empty lines of command output, for a human-readable failure summary that reaches
 * the operator. The whole output is scrubbed first, so choosing the tail cannot cut a secret in
 * half and leave a part no rule matches.
 * @param output
 * @param max
 * @returns The trailing meaningful lines joined by newline.
 */
export function lastMeaningfulLines(output: string, max: number): string {
	const lines = scrubSecrets(output)
		.split(/\r?\n/)
		.map((line) => line.trimEnd())
		.filter((line) => line.trim().length > 0);
	return lines.slice(-max).join('\n');
}

interface CommandCapture {
	cleanup: () => void;
	close: () => void;
	outputPath: string;
	stdioFd: number;
}

function createCommandCapture(): CommandCapture {
	const dir = mkdtempSync(join(tmpdir(), 'aidd-app-launcher-'));
	const outputPath = join(dir, 'command-output.log');
	const stdioFd = openSync(outputPath, 'w');
	let closed = false;
	return {
		cleanup: () => {
			try {
				rmSync(dir, { force: true, recursive: true });
			} catch {
				// A launched descendant may briefly inherit the output file on Windows.
			}
		},
		close: () => {
			if (closed) return;
			closed = true;
			closeSync(stdioFd);
		},
		outputPath,
		stdioFd,
	};
}

function readOutputTail(path: string): string {
	try {
		const { size } = statSync(path);
		if (size === 0) return '';
		const fd = openSync(path, 'r');
		try {
			const length = Math.min(size, MAX_CAPTURE_BYTES);
			const buffer = Buffer.alloc(length);
			readSync(fd, buffer, 0, length, size - length);
			return buffer.toString('utf8');
		} finally {
			closeSync(fd);
		}
	} catch {
		return '';
	}
}

export async function runProjectCommand(
	projectPath: string,
	command: CommandArgs,
): Promise<CommandResult> {
	let capture: CommandCapture | null = null;
	try {
		capture = createCommandCapture();
		const child = Bun.spawn(resolveProgramCommand(command), {
			cwd: projectPath,
			env: buildProjectCommandEnv(),
			stderr: capture.stdioFd,
			stdin: 'ignore',
			stdout: capture.stdioFd,
			windowsHide: true,
		});
		capture.close();
		const code = await child.exited;
		return { code, output: readOutputTail(capture.outputPath), signal: child.signalCode };
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		throw new HttpError(`Failed to spawn command "${commandLabel(command)}": ${message}`, 500);
	} finally {
		capture?.close();
		capture?.cleanup();
	}
}

export async function runStopCommand(projectPath: string, command: CommandArgs): Promise<boolean> {
	const result = await runProjectCommand(projectPath, command);
	if (result.code === 0) return true;
	webLogger.warn(
		{
			code: result.code,
			command: commandLabel(command),
			output: result.output,
			projectPath,
			signal: result.signal,
		},
		'app launcher stop command failed',
	);
	return false;
}

/**
 * Stops a launched app: the process the launcher started, and whatever it started in turn.
 *
 * A launch command is usually a script that starts the real servers detached, so they outlive it
 * (`bun run dev` starting Vite). A signal reaches only the process it names: the named process
 * died, this function returned satisfied, and the dev server kept the port, twice observed, each
 * time needing the port holder killed by hand before the app could start again. So the whole tree
 * is held before the first signal, since afterwards the link to it is gone or unreliable.
 *
 * The number comes from a launch row, perhaps written by an earlier panel, and may belong to
 * another program by now. Unless the process holding it was already running when it was
 * recorded, nothing is signalled.
 * @param pid The launched process.
 * @param recordedAt When that number was recorded, in Unix milliseconds.
 * @param deps The process list, the hold and the log.
 * @throws HttpError 500 when the app may still be running, so its row must not say it stopped.
 */
export async function stopTrackedPid(
	pid: number,
	recordedAt: number,
	deps: StopDeps = systemStopDeps,
): Promise<void> {
	const launched = await identifyRecorded(pid, recordedAt, deps.open);
	if (launched === 'ended') {
		webLogger.info({ pid }, 'app launcher found the launched process already ended');
		return;
	}
	if (pid === process.pid) {
		throw new HttpError(`Refused to stop pid ${String(pid)}: it is aidd itself`, 500);
	}
	if (launched === 'unknown') {
		throw new HttpError(
			`Nothing was stopped: aidd can't tell whether pid ${String(pid)} is still this app`,
			500,
		);
	}
	const { complete, rootSeen, stopped, survivors } = await stopOwned([launched], {
		ask: { signals: ['SIGINT', 'SIGTERM'], waitMs: SIGNAL_GRACE_MS },
		deps,
	});
	const leftovers = stopped.filter((entry) => entry.pid !== pid).map((entry) => entry.pid);
	if (leftovers.length > 0) {
		webLogger.info({ pid, stopped: leftovers }, 'app launcher stopped what the app started');
	}
	// Gone between the two looks: it ended by itself, and there was nothing left to hold.
	if (complete || (!rootSeen && !isPidAlive(pid))) return;
	throw new HttpError(
		survivors.length > 0
			? `The app did not stop: still running as pid ${survivors.join(', ')}`
			: "The app was told to stop, but aidd can't confirm that everything it started has ended",
		500,
	);
}

// Stops a Spernakit app through its own stop script. A pid file holds only a number, and its time
// changes when the file is copied or restored, so neither shows whose process that is now. What is
// still running under one afterwards is reported and never stopped by its number. The numbers are
// read before the script too, because it deletes its pid files even when it couldn't stop the app.
async function stopSpernakitApp(projectPath: string, stopCommand: CommandArgs): Promise<void> {
	const before = await readSpernakitPids(projectPath);
	const alreadyEnded = before.length > 0 && !before.some((pid) => isPidAlive(pid));
	const stopped = await runStopCommand(projectPath, stopCommand);
	const named = new Set([...before, ...(await readSpernakitPids(projectPath))]);
	const live = await stillAlive([...named], EXIT_SETTLE_MS);
	const outcome = `The app's stop script ${stopped ? 'ran' : 'failed'}`;
	if (live.length > 0) {
		throw new HttpError(
			`${outcome}, and its pid files named processes that are still running: ` +
				`${live.join(', ')}. aidd can't prove they are this app, so it left them running. ` +
				'If they are, stop them yourself.',
			500,
		);
	}
	// The script also fails when all it finds is the files of an app that had already crashed.
	if (stopped || alreadyEnded) return;
	throw new HttpError(`${outcome}, so aidd can't confirm that the app has stopped`, 500);
}

async function stillAlive(pids: readonly number[], waitMs: number): Promise<number[]> {
	const deadline = Date.now() + waitMs;
	let live = pids.filter((pid) => isPidAlive(pid));
	while (live.length > 0 && Date.now() < deadline) {
		await sleep(50);
		live = live.filter((pid) => isPidAlive(pid));
	}
	return live;
}

/**
 * Stops a running launch: a Spernakit app through its stop script, a generic app through the pid
 * the launcher recorded when it started it.
 * @param projectPath The launched project.
 * @param launch The launch row's pid and when it was recorded, used for a generic launch.
 * @param launch.pid The launched process.
 * @param launch.startedAt When the row was written, just after the process started.
 * @param spernakitStop The Spernakit stop command, for a Spernakit launch only.
 * @throws HttpError 500 when a generic launch has no pid, or the app may still be running.
 */
export async function signalAppStop(
	projectPath: string,
	launch: { pid: null | number; startedAt: null | number },
	spernakitStop: CommandArgs | undefined,
): Promise<void> {
	if (spernakitStop) {
		await stopSpernakitApp(projectPath, spernakitStop);
		return;
	}
	const { pid, startedAt } = launch;
	if (pid === null) throw new HttpError('Launch row has no pid', 500);
	if (isPidAlive(pid)) await stopTrackedPid(pid, startedAt ?? 0);
}
