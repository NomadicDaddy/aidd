import { spyOn } from 'bun:test';

import { guardProcessStops } from '../../../shared/src/lib/processHold.ts';
import {
	type CliActiveRunRecord,
	createCliActiveRunRecord,
	writeCliActiveRunRecord,
} from '../../../shared/src/metadata/active-runs.ts';

/** A real process standing in for a run's CLI, ended by the test. */
export function spawnSleeper(): Bun.Subprocess {
	return Bun.spawn([process.execPath, '-e', 'await Bun.sleep(60_000)'], {
		stderr: 'ignore',
		stdout: 'ignore',
		windowsHide: true,
	});
}

/**
 * Makes one live pid refuse every signal with EPERM, as a process started as administrator does.
 * Once it has really exited the system's own answer, ESRCH, comes through.
 * @param pid - The process to protect.
 * @returns The restore function and the signals, other than probes, that were tried on it.
 */
export function refuseSignals(pid: number): { restore: () => void; signals: unknown[] } {
	const original = process.kill.bind(process);
	const signals: unknown[] = [];
	const spy = spyOn(process, 'kill').mockImplementation((target, signal) => {
		if (target !== pid) return original(target, signal);
		original(target, 0);
		if (signal !== 0) signals.push(signal);
		throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
	});
	// A stop on Windows goes through a handle, not process.kill, so it is refused here.
	const allowed = guardProcessStops((identity) => {
		if (identity.pid !== pid) return allowed?.(identity) ?? true;
		signals.push('SIGKILL');
		return false;
	});
	const restore = (): void => {
		spy.mockRestore();
		guardProcessStops(allowed);
	};
	return { restore, signals };
}

/** Writes and returns a running CLI record whose heartbeat is `ageMs` old. */
export async function writeRunRecord(
	projectDir: string,
	run: { ageMs: number; id: string; pid: number; pidStartId: null | string },
): Promise<CliActiveRunRecord> {
	const at = Date.now() - run.ageMs;
	const record: CliActiveRunRecord = {
		...createCliActiveRunRecord({
			backend: 'codex',
			id: run.id,
			mode: 'coding',
			model: undefined,
			projectDir,
			provider: undefined,
			reasoningEffort: 'low',
			source: 'cli',
		}),
		heartbeatAt: at,
		pid: run.pid,
		pidStartId: run.pidStartId,
		startedAt: at,
		state: 'running',
	};
	await writeCliActiveRunRecord(record);
	return record;
}
