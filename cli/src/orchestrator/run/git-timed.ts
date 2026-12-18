// A git call for run teardown: English messages (so a refusal can be told from a failure part way
// through), an optional index file and stdin, and a deadline. A call that overruns is killed and
// reports `code: null`, which callers treat as stopped part way, never as success.

import { gitExecutable } from 'aidd-shared/lib/executables';
import { buildProjectCommandEnv } from 'aidd-shared/subprocess-env';

/** How long one teardown step may take: removing a large checkout can be slow on Windows. */
export const TEARDOWN_STEP_TIMEOUT_MS = 60_000;

export interface GitTimedResult {
	/** The exit code, or null when the call overran its deadline and was killed. */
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

export async function gitTimed(
	cwd: string,
	args: string[],
	options: GitTimedOptions = {},
): Promise<GitTimedResult> {
	let proc: Bun.Subprocess<'ignore' | Uint8Array, 'pipe', 'pipe'>;
	try {
		proc = Bun.spawn([gitExecutable(), '-C', cwd, ...args], {
			env: { ...buildProjectCommandEnv(), ...options.env, LANG: 'C', LC_ALL: 'C' },
			stderr: 'pipe',
			stdin: options.stdin === undefined ? 'ignore' : new TextEncoder().encode(options.stdin),
			stdout: 'pipe',
			windowsHide: true,
		});
	} catch (err) {
		return { code: -1, stderr: err instanceof Error ? err.message : String(err), stdout: '' };
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	const overrun = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(null), options.timeoutMs ?? TEARDOWN_STEP_TIMEOUT_MS);
	});
	const finished = Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	const result = await Promise.race([finished, overrun]);
	clearTimeout(timer);
	if (result === null) {
		proc.kill();
		return { code: null, stderr: '', stdout: '' };
	}
	const [stdout, stderr, code] = result;
	return { code, stderr: stderr.trim(), stdout: stdout.trim() };
}
