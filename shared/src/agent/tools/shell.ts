import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { credentialStoreAt, credentialStoreRefusal } from '../../lib/credential-paths.ts';
import { resolveProgramCommand } from '../../lib/executables.ts';
import { killProcessTree, stopProcessTree, type TreeStopReport } from '../../lib/processTree.ts';
import { agentMarkerEnv, buildToolSubprocessEnv } from '../../subprocess-env.ts';
import { augmentEnvPathForGitBash, resolvedBash } from './bash-runtime.ts';
import {
	excludedSearchDirs,
	maxCommandOutputChars,
	maxToolTimeoutMs,
	resolveWorkspacePath,
	truncate,
} from './constants.ts';
import { SEARCH_DEADLINE_MS, searchStop, type SearchStop } from './search-bounds.ts';
import { checkBashWorkspacePolicy } from './shell-policy.ts';

// Default raised from 120s: completion-gate commands (test suites, bun run smoke:qc,
// migrations) routinely exceed two minutes and were dying mid-gate; the idle-kill watchdog
// still bounds a truly hung command. Models can extend per-call via timeout_ms.
const defaultBashTimeoutMs = 300_000;

// Zero, negative and non-finite values made the timer fire at once (with Node's negative and
// overflow warnings), and anything past the ceiling outlived the idle monitor, so a declared
// timeout is refused before spawning unless it is a positive number within the ceiling.
function resolveBashTimeoutMs(value: unknown): number | string {
	if (value === undefined || value === null) return defaultBashTimeoutMs;
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
		return 'ERROR: timeout_ms must be a positive, finite number of milliseconds';
	}
	if (value > maxToolTimeoutMs) {
		return `ERROR: timeout_ms must not exceed ${maxToolTimeoutMs}ms`;
	}
	return value;
}

// The loop's signal ends an in-flight subprocess the way the timeout does: the whole tree dies and
// the tool still returns a bounded result naming why, so the transcript records the cancellation.
function abortReason(signal: AbortSignal | undefined): string {
	const reason: unknown = signal?.reason;
	return reason instanceof Error ? reason.message : String(reason);
}

// A cancellation that could not confirm the whole tree is gone says so in the tool result,
// instead of reading as a clean stop while a descendant keeps working.
function incompleteStop(report: TreeStopReport): string {
	if (report.complete) return '';
	if (!report.tableRead) {
		return 'WARNING: cleanup incomplete: the process table could not be read, so child processes may still be running';
	}
	if (report.survivors.length > 0) {
		return `WARNING: cleanup incomplete: still running after the kill: pid ${report.survivors.join(', ')}`;
	}
	return 'WARNING: cleanup incomplete: the command exited before its process tree was read, so child processes it started may still be running';
}

// The diagnostics are what a caller acts on, so the output bound trims the command's own output
// and never the timeout, abort, cleanup or exit-code lines that follow it.
export function formatBashResult(
	output: { stderr: string; stdout: string },
	errors: string[],
	exitCode: number | string,
): string {
	let body = '';
	if (output.stdout) body += output.stdout;
	if (output.stderr) body += `${body ? '\n' : ''}STDERR:\n${output.stderr}`;
	const exitLine = `[exit code: ${exitCode}]`;
	const tailLength = [...errors, exitLine].join('\n').length + 1;
	let result = truncate(
		body,
		Math.max(0, maxCommandOutputChars - tailLength),
		'output truncated at 50000 chars',
	);
	for (const error of errors) result += `${result ? '\n' : ''}${error}`;
	return `${result}\n${exitLine}`;
}

function onAbort(signal: AbortSignal | undefined): {
	aborted: Promise<'aborted'>;
	release: () => void;
} {
	let release = (): void => {};
	const aborted = new Promise<'aborted'>((resolve) => {
		if (!signal) return;
		if (signal.aborted) {
			resolve('aborted');
			return;
		}
		const listener = (): void => resolve('aborted');
		signal.addEventListener('abort', listener, { once: true });
		release = () => signal.removeEventListener('abort', listener);
	});
	return { aborted, release };
}

export async function runBash(
	args: Record<string, unknown>,
	cwd: string,
	signal?: AbortSignal,
	root?: string,
): Promise<string> {
	if (typeof args.command !== 'string' || args.command.trim() === '') {
		return 'ERROR: command must be a non-empty string';
	}
	const timeoutMs = resolveBashTimeoutMs(args.timeout_ms);
	if (typeof timeoutMs === 'string') return timeoutMs;
	const command = args.command;
	const bash = resolvedBash();
	if ('error' in bash) return `ERROR: ${bash.error}`;
	const policyError = checkBashWorkspacePolicy(command, cwd, root);
	if (policyError) return policyError;
	if (signal?.aborted) return `ERROR: Command aborted before it started: ${abortReason(signal)}`;
	const abort = onAbort(signal);
	try {
		const proc = Bun.spawn([bash.path, '-c', command], {
			cwd,
			// PATH is augmented with Git's toolchain dirs: a non-login `bash.exe -c` never
			// self-prepends /usr/bin, so on a stock Windows PATH (Git\cmd only) every coreutil
			// would otherwise exit 127 "command not found".
			// The agent marker is what the repository's pre-push force-push guard reads; the
			// policy above denies the spellings it knows, the hook judges the ref update itself.
			env: augmentEnvPathForGitBash(bash.path, {
				...buildToolSubprocessEnv(),
				...agentMarkerEnv(),
				// A wider root lets git read other repositories; this keeps `status` and `diff` there
				// from refreshing their index (shell-policy-git-elsewhere.ts).
				...(root === undefined || resolve(root) === resolve(cwd)
					? {}
					: { GIT_OPTIONAL_LOCKS: '0' }),
			}),
			stderr: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		});
		const stdoutPromise = new Response(proc.stdout).text();
		const stderrPromise = new Response(proc.stderr).text();
		const timeout = sleep(timeoutMs, 'timeout' as const);
		const exitResult = await Promise.race([proc.exited, timeout, abort.aborted]);
		const timedOut = exitResult === 'timeout';
		const aborted = exitResult === 'aborted';

		if (timedOut) {
			// The Windows tree enumeration inside killProcessTree is bounded by this budget and
			// degrades to a root-only kill if the snapshot does not arrive in time; proc.exited
			// resolves as soon as the root dies either way.
			await Promise.race([proc.exited, killProcessTree(proc.pid, 250)]);
		}
		// Cancellation waits for the whole tree instead of racing the root's exit: a descendant
		// left running would keep working after the run reported it stopped.
		const cleanup = aborted ? incompleteStop(await stopProcessTree(proc.pid)) : '';

		// A killed tree can leave a pipe open past its own death; after a cancellation the output
		// is partial anyway, so the stop is not held up a full second waiting for it.
		const readBudgetMs = aborted ? 250 : 1000;
		const [stdout, stderr] = await Promise.all([
			readWithTimeout(stdoutPromise, readBudgetMs),
			readWithTimeout(stderrPromise, readBudgetMs),
		]);

		const errors: string[] = [];
		if (timedOut) errors.push(`ERROR: Command timed out after ${timeoutMs}ms`);
		if (aborted) errors.push(`ERROR: Command aborted: ${abortReason(signal)}`);
		if (cleanup) errors.push(cleanup);
		// The race result is the exit status, 'timeout' or 'aborted': the reported exit code.
		return formatBashResult({ stderr, stdout }, errors, exitResult);
	} catch (error) {
		return `ERROR: Failed to execute command: ${error instanceof Error ? error.message : String(error)}`;
	} finally {
		abort.release();
	}
}

async function readWithTimeout(read: Promise<string>, timeoutMs: number): Promise<string> {
	const result = await Promise.race([read, sleep(timeoutMs, '')]);
	return typeof result === 'string' ? result : '';
}

/**
 * Drop every match from a credential store, so a directory search can't return what read_file
 * refuses. rg ends each path with a NUL (`--null`), which no path contains; the colon it stands
 * in for is put back on the lines that stay.
 */
function withoutCredentialStores(stdout: string, cwd: string): string {
	const labels = new Map<string, string | undefined>();
	const kept: string[] = [];
	for (const line of stdout.split('\n')) {
		const end = line.indexOf('\0');
		if (end === -1) {
			kept.push(line);
			continue;
		}
		const path = line.slice(0, end);
		if (!labels.has(path)) labels.set(path, credentialStoreAt(resolve(cwd, path)));
		if (labels.get(path) === undefined) kept.push(`${path}:${line.slice(end + 1)}`);
	}
	return kept.join('\n');
}

/**
 * rg's command line for one search: bounded per file and per match count, skipping the excluded
 * folders, and narrowed to `include` when given.
 * @param pattern - The search pattern.
 * @param include - The caller's file glob, when there is one.
 * @param searchPath - The resolved folder or file to search.
 * @returns The command, its program still to be resolved from PATH.
 */
function rgCommand(pattern: string, include: unknown, searchPath: string): string[] {
	const rgArgs = ['rg', '--null', '--no-heading', '--line-number', '--max-count', '50'];
	rgArgs.push('--max-filesize', '256K');
	for (const dir of excludedSearchDirs) {
		rgArgs.push('--glob', `!${dir}`);
	}
	if (typeof include === 'string' && include.trim() !== '') {
		rgArgs.push('--glob', include);
	}
	rgArgs.push('--', pattern, searchPath);
	return rgArgs;
}

/**
 * A search the caller cancelled or the deadline stopped: its process tree is ended, and a stop
 * that couldn't be confirmed is reported with it.
 * @param pid - rg's process id.
 * @param stop - Why the search stopped.
 * @param signal - The caller's cancellation, for its reason.
 * @param deadlineMs - The deadline, for the timeout message.
 * @returns The error result.
 */
async function stoppedGrep(
	pid: number,
	stop: SearchStop,
	signal: AbortSignal | undefined,
	deadlineMs: number,
): Promise<string> {
	const cleanup = incompleteStop(await stopProcessTree(pid));
	const message =
		stop === 'aborted'
			? `ERROR: grep aborted: ${abortReason(signal)}`
			: `ERROR: grep timed out after ${String(deadlineMs)}ms`;
	return cleanup ? `${message}\n${cleanup}` : message;
}

/** rg's exit as the tool reports it: matches with credential stores taken out, or none. */
function grepOutput(exitCode: number, stdout: string, stderr: string, cwd: string): string {
	if (exitCode === 1) return 'No matches found.';
	if (exitCode !== 0) return `ERROR: grep failed: ${stderr}`;
	return (
		truncate(
			withoutCredentialStores(stdout, cwd).trim(),
			maxCommandOutputChars,
			'output truncated at 50000 chars',
		) || 'No matches found.'
	);
}

export async function grepWorkspace(
	args: Record<string, unknown>,
	cwd: string,
	signal?: AbortSignal,
	deadlineMs = SEARCH_DEADLINE_MS,
	root?: string,
): Promise<string> {
	if (typeof args.pattern !== 'string' || args.pattern.trim() === '') {
		return 'ERROR: pattern must be a non-empty string';
	}
	const resolved = resolveWorkspacePath(args.path ?? '.', cwd, root);
	if ('error' in resolved) return resolved.error;
	const store = credentialStoreAt(resolved.path);
	if (store !== undefined) return credentialStoreRefusal(resolved.path, store);
	if (signal?.aborted) return `ERROR: grep aborted before it started: ${abortReason(signal)}`;
	const stop = searchStop(signal, deadlineMs);
	try {
		// rg is resolved from PATH here, inside the try, so a missing rg reads as one.
		const proc = Bun.spawn(
			resolveProgramCommand(rgCommand(args.pattern, args.include, resolved.path)),
			{
				cwd,
				env: buildToolSubprocessEnv(),
				stderr: 'pipe',
				stdout: 'pipe',
				windowsHide: true,
			},
		);
		const stdoutPromise = new Response(proc.stdout).text();
		const stderrPromise = new Response(proc.stderr).text();
		const exitCode = await Promise.race([proc.exited, stop.stopped]);
		if (typeof exitCode === 'string')
			return await stoppedGrep(proc.pid, exitCode, signal, deadlineMs);
		const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
		return grepOutput(exitCode, stdout, stderr, cwd);
	} catch (error) {
		return `ERROR: grep failed: ${error instanceof Error ? error.message : String(error)}`;
	} finally {
		stop.release();
	}
}
