import { augmentEnvPathForGitBash, resolvedBash } from 'aidd-shared/agent/tools/bash-runtime';
import { buildToolSubprocessEnv } from 'aidd-shared/subprocess-env';

import type { StepContainment } from './shellQuiescence.ts';
import type { StepDispatchResult } from './types.ts';

import { canonicalProjectPath, pathIsInside } from '../../paths.ts';
import { samePath } from '../project/discovery.ts';
import { formatOutputSummary } from './helpers.ts';
import { stepContainment } from './shellQuiescence.ts';

// Spawns a bash command and tracks the child process in the session-scoped registry
// so SessionLifecycle.stopSession can kill it. Shared by the shell step handler and
// the hook runner. The step ends only once nothing the command started is still running
// (see shellQuiescence.ts), and the invocation stays in the registry until then.
export class ShellCommandRunner {
	private readonly activeShellProcesses: Map<string, Set<ReturnType<typeof Bun.spawn>>>;
	private readonly containment: (requireContainment: boolean) => StepContainment;
	private readonly getAllowedRoots: () => readonly string[];
	private readonly noProjectDirFor: (executionId: string) => Promise<null | string>;

	constructor(input: {
		activeShellProcesses: Map<string, Set<ReturnType<typeof Bun.spawn>>>;
		/** Injectable for tests; defaults to this platform's containment. */
		containment?: (requireContainment: boolean) => StepContainment;
		getAllowedRoots: () => readonly string[];
		/**
		 * The no-project directory of a scheduled execution with no project, or null for any other
		 * (scheduled/noProjectDir.ts). Absent, no session gets the exception.
		 */
		noProjectDirFor?: (executionId: string) => Promise<null | string>;
	}) {
		this.activeShellProcesses = input.activeShellProcesses;
		this.containment = input.containment ?? stepContainment;
		this.getAllowedRoots = input.getAllowedRoots;
		this.noProjectDirFor = input.noProjectDirFor ?? (async () => null);
	}

	async run(
		command: string,
		cwd: string,
		sessionId: string,
		options: {
			metadataOnly?: boolean | undefined;
			scheduledTaskExecutionId?: string | undefined;
		} = {},
	): Promise<StepDispatchResult> {
		// Re-applies audit-security-1778849957-recipe-shell-step-cwd-bypasses-allowed-roots:
		// recipe shell-step cwd must stay inside the configured allowed roots. Fail closed
		// before spawning so operator-editable recipe config cannot escape the sandbox.
		const allowedRoots = this.getAllowedRoots();
		if (
			!allowedRoots.some((root) => pathIsInside(root, cwd)) &&
			!(await this.isNoProjectDir(cwd, options.scheduledTaskExecutionId))
		) {
			return { errorMessage: 'Shell step cwd is outside allowed roots', ok: false };
		}
		const bash = resolvedBash();
		if ('error' in bash) return { errorMessage: bash.error, ok: false };
		const containment = this.containment(options.metadataOnly === true);
		const prepared = await containment.prepare([bash.path, '-lc', command]);
		if ('error' in prepared) {
			await containment.settle();
			return { errorMessage: `Shell step was not run: ${prepared.error}`, ok: false };
		}

		const childProcess = Bun.spawn(prepared.argv, {
			cwd,
			env: augmentEnvPathForGitBash(bash.path, buildToolSubprocessEnv()),
			stderr: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		});
		containment.attach(childProcess.pid);
		const active = this.activeShellProcesses.get(sessionId) ?? new Set();
		active.add(childProcess);
		this.activeShellProcesses.set(sessionId, active);
		const stdoutStream =
			childProcess.stdout instanceof ReadableStream ? childProcess.stdout : null;
		const stderrStream =
			childProcess.stderr instanceof ReadableStream ? childProcess.stderr : null;
		const [stdout, stderr, exitCode, settled] = await (async () => {
			const output = await Promise.all([
				stdoutStream ? new Response(stdoutStream).text() : Promise.resolve(''),
				stderrStream ? new Response(stderrStream).text() : Promise.resolve(''),
				childProcess.exited,
			]);
			return [...output, await containment.settle()] as const;
		})().finally(() => {
			active.delete(childProcess);
			if (active.size === 0) this.activeShellProcesses.delete(sessionId);
		});
		const summary = formatOutputSummary(stdout, stderr);
		if ('error' in settled) {
			return {
				errorMessage: `Shell step could not be confirmed finished: ${settled.error}`,
				exitCode,
				ok: false,
				outputSummary: summary,
			};
		}
		const stoppedNote =
			settled.stopped.length > 0
				? `\n[aidd stopped ${String(settled.stopped.length)} process(es) the step left running: ${settled.stopped.join(', ')}]`
				: '';
		return {
			errorMessage:
				exitCode === 0 ? undefined : stderr.trim() || `Command exited ${exitCode}`,
			exitCode,
			ok: exitCode === 0,
			outputSummary: `${summary}${stoppedNote}`,
		};
	}

	/**
	 * Whether `cwd` is exactly the no-project directory of the scheduled execution this step's
	 * session belongs to. A session the scheduler started with no project works there, outside
	 * every root; any other directory outside the roots, a subdirectory of it included, is refused,
	 * and so is that directory when it leads out of the data directory through a link.
	 * @param cwd The step's working directory.
	 * @param executionId The session's scheduled execution, when the server recorded one.
	 * @returns True only for that one directory of such a session.
	 */
	private async isNoProjectDir(cwd: string, executionId: string | undefined): Promise<boolean> {
		if (!executionId) return false;
		const own = await this.noProjectDirFor(executionId).catch(() => null);
		return own !== null && samePath(canonicalProjectPath(cwd), own);
	}
}
