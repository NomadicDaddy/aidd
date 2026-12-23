import { type HeldProcess, holdProcess } from 'aidd-shared/lib/processHold';
import { isProcessPossiblyAlive } from 'aidd-shared/lib/processLiveness';
import { type StopDeps, stopOwned, systemStopDeps } from 'aidd-shared/lib/processStop';
import { parseWebPidRecord, type WebPidRecord } from 'aidd-shared/lib/webPidRecord';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const pidFileName = 'backend';

export function parseNetstatListeningPids(output: string, port: number): string[] {
	const pids = new Set<string>();
	for (const line of output.split(/\r?\n/)) {
		const parts = line.trim().split(/\s+/);
		if (parts.length < 5) continue;
		const protocol = parts[0]?.toUpperCase();
		const localAddress = parts[1];
		const state = parts[3]?.toUpperCase();
		const pid = parts[4];
		if (protocol !== 'TCP' || localAddress === undefined || state !== 'LISTENING') continue;
		if (pid === undefined || !/^\d+$/.test(pid)) continue;
		if (localAddress.endsWith(`:${port}`)) {
			pids.add(pid);
		}
	}
	return [...pids];
}

function findPidsOnPortWindows(port: number): string[] {
	const result = spawnSync('netstat', ['-ano'], {
		encoding: 'utf8',
		stdio: ['pipe', 'pipe', 'pipe'],
	});
	if (result.status !== 0 || !result.stdout) return [];
	return parseNetstatListeningPids(result.stdout, port);
}

function findPidsOnPortUnix(port: number): string[] {
	const result = spawnSync('lsof', [`-tiTCP:${String(port)}`, '-sTCP:LISTEN'], {
		encoding: 'utf8',
		stdio: ['pipe', 'pipe', 'pipe'],
	});
	if (result.status !== 0 || !result.stdout) return [];
	return [
		...new Set(
			result.stdout
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter((line) => /^\d+$/.test(line)),
		),
	];
}

export function findPidsOnPort(port: number): string[] {
	return process.platform === 'win32' ? findPidsOnPortWindows(port) : findPidsOnPortUnix(port);
}

function pidFilePath(logsDir: string): string {
	return join(logsDir, `${pidFileName}.pid`);
}

function removePidFile(logsDir: string): void {
	const path = pidFilePath(logsDir);
	try {
		if (existsSync(path)) {
			unlinkSync(path);
		}
	} catch {
		// Best-effort cleanup only.
	}
}

export function readPidFile(logsDir: string): null | WebPidRecord {
	const path = pidFilePath(logsDir);
	if (!existsSync(path)) return null;
	const record = parseWebPidRecord(readFileSync(path, 'utf8'));
	if (!record) {
		removePidFile(logsDir);
		return null;
	}
	return record;
}

export async function waitForPortReleased(port: number, timeoutMs: number): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const pids = findPidsOnPort(port).filter((pid) => Number(pid) !== process.pid);
		if (pids.length === 0) return true;
		if (Date.now() >= deadline) return false;
		await Bun.sleep(250);
	}
}

/**
 * What a forced stop did. `none`: no recorded backend was running. `unconfirmed`: it was told to
 * stop, but it or something it started may still be running.
 */
export type PidFileStop = 'none' | 'stopped' | 'unconfirmed';

/**
 * Stops the held backend and everything proven to descend from it. POSIX asks first and waits up
 * to ten seconds; Windows has no such signal, so there it is ended outright.
 */
async function stopHeldBackend(
	held: HeldProcess,
	label: string,
	deps: StopDeps,
): Promise<PidFileStop> {
	const { pid } = held.identity;
	const { complete, survivors } = await stopOwned([held.identity], {
		ask: { signals: ['SIGTERM'], waitMs: 10_000 },
		deps,
		timeoutMs: 5_000,
	});
	if (complete) {
		console.log(`   Stopped process ${pid} (${label})`);
		return 'stopped';
	}
	console.log(
		survivors.length > 0
			? `   Could not stop process ${survivors.join(', ')} (${label})`
			: `   Told process ${pid} to stop (${label}), but can't confirm that everything it started has ended`,
	);
	return 'unconfirmed';
}

/**
 * Force-stops the backend named by `backend.pid`, but only when the live process at that pid has
 * the start time the backend recorded. A crashed backend leaves its file behind, and the pid it
 * names can belong to any process by the time someone runs `stop:web --force`. The file is removed
 * once it no longer names a live backend or the stop is confirmed, never before.
 */
export async function stopPidFileProcess(
	logsDir: string,
	port: number,
	deps: StopDeps = systemStopDeps,
): Promise<PidFileStop> {
	const record = readPidFile(logsDir);
	if (record === null) return 'none';
	const { pid, startId } = record;
	const file = `${pidFileName}.pid`;
	if (pid === process.pid) {
		console.log(`   Refusing to stop current process (PID ${pid})`);
		return 'none';
	}
	if (!isProcessPossiblyAlive(pid)) {
		console.log(`   Stale ${file} found for PID ${pid}; cleaned up`);
		removePidFile(logsDir);
		return 'none';
	}
	const held = startId === undefined ? null : await holdProcess({ pid, startId }, deps.open);
	if (held === null) {
		console.log(
			`   PID ${pid} in ${file} is not the recorded backend, or can't be proven to be; leaving it alone`,
		);
		removePidFile(logsDir);
		return 'none';
	}
	try {
		console.log(`   Found web backend via ${file} (PID ${pid})`);
		const stopped = await stopHeldBackend(held, `web port ${port}`, deps);
		if (stopped === 'stopped') removePidFile(logsDir);
		return stopped;
	} finally {
		held.release();
	}
}

/**
 * Returns the dead PID(s) an orphaned socket is bound to, or null when the port is
 * free or still held by a live process. An orphaned binding is left when a server
 * is terminated while a process that inherited its listen-socket handle is still
 * alive (or lingers after such a holder exits, before the OS reaps the binding):
 * there is no live process to kill, so a new server cannot bind until a reboot.
 */
export function findOrphanedSocketPids(
	port: number,
	findPids: typeof findPidsOnPort = findPidsOnPort,
): null | number[] {
	const bound = findPids(port)
		.map(Number)
		.filter((pid) => pid !== process.pid);
	if (bound.length === 0) return null;
	const dead = bound.filter((pid) => !isProcessPossiblyAlive(pid));
	return dead.length === bound.length ? dead : null;
}

export interface ActiveRunPortPin {
	id: string;
	pid: number;
	projectPath: string;
}

/** Report an orphaned (reboot-only) port binding with remediation guidance. */
export function reportOrphanedSocket(
	port: number,
	orphanedPids: number[],
	activeRuns: ActiveRunPortPin[] = [],
): void {
	const pidList = orphanedPids.join(', ');
	console.log(
		`Port ${port} is still held by an orphaned socket bound to PID(s) ${pidList} that no longer exist.`,
	);
	console.log(
		'   This is a stale TCP binding left by an ungracefully-terminated server; there is no process to kill.',
	);
	if (activeRuns.length > 0) {
		console.log('   Active aidd run process(es) may still be pinning an inherited socket:');
		for (const run of activeRuns) {
			console.log(`   - ${run.id} (PID ${run.pid}, ${run.projectPath})`);
		}
		console.log('   Wait for those runs to finish, or stop/kill them from the Runs page.');
		return;
	}
	if (process.platform === 'win32') {
		console.log('   Free it by rebooting, or `netsh int ip reset` followed by a reboot.');
	}
}
