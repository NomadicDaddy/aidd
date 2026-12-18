// A git call for run teardown: English messages (so a refusal can be told from a failure part way
// through), an optional index file and stdin, and a deadline. It never throws. A call that overruns
// is killed, and its exit is awaited for a bounded time so the result is reported only once git has
// stopped (or is known not to have); either way it reports `code: null`, which callers treat as
// stopped part way, never as success.

import { gitExecutable } from 'aidd-shared/lib/executables';
import { buildProjectCommandEnv } from 'aidd-shared/subprocess-env';

/** How long one teardown step may take: removing a large checkout can be slow on Windows. */
export const TEARDOWN_STEP_TIMEOUT_MS = 60_000;

/** How long a killed git is given to exit before the call reports regardless. */
const KILL_SETTLE_MS = 5_000;

export interface GitTimedResult {
	/** The exit code; null when the call overran its deadline and was killed; -1 when git could
	 * not be started or its output could not be read. */
	code: null | number;
	stderr: string;
	stdout: string;
}

export interface GitTimedOptions {
	/** Extra environment, such as GIT_INDEX_FILE for a temporary index. */
	env?: Record<string, string>;
	stdin?: string;
	timeoutMs?: number;
}

function after<T>(ms: number, value: T): { cancel: () => void; promise: Promise<T> } {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const promise = new Promise<T>((resolve) => {
		timer = setTimeout(() => resolve(value), ms);
	});
	return { cancel: () => clearTimeout(timer), promise };
}

function failure(err: unknown): GitTimedResult {
	return { code: -1, stderr: err instanceof Error ? err.message : String(err), stdout: '' };
}

async function settle(
	proc: Bun.Subprocess<'ignore' | Uint8Array, 'pipe', 'pipe'>,
	timeoutMs: number,
): Promise<GitTimedResult> {
	const deadline = after(timeoutMs, null);
	const finished = Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	// A read that fails after the deadline has already decided the result must not go unhandled.
	finished.catch(() => undefined);
	const result = await Promise.race([finished, deadline.promise]);
	deadline.cancel();
	if (result !== null) {
		const [stdout, stderr, code] = result;
		return { code, stderr: stderr.trim(), stdout: stdout.trim() };
	}
	proc.kill();
	const settled = after(KILL_SETTLE_MS, undefined);
	await Promise.race([proc.exited, settled.promise]);
	settled.cancel();
	return { code: null, stderr: '', stdout: '' };
}

export async function gitTimed(
	cwd: string,
	args: string[],
	options: GitTimedOptions = {},
): Promise<GitTimedResult> {
	try {
		const proc = Bun.spawn([gitExecutable(), '-C', cwd, ...args], {
			env: { ...buildProjectCommandEnv(), ...options.env, LANG: 'C', LC_ALL: 'C' },
			stderr: 'pipe',
			stdin: options.stdin === undefined ? 'ignore' : new TextEncoder().encode(options.stdin),
			stdout: 'pipe',
			windowsHide: true,
		});
		return await settle(proc, options.timeoutMs ?? TEARDOWN_STEP_TIMEOUT_MS);
	} catch (err) {
		return failure(err);
	}
}
