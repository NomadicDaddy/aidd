import { augmentEnvPathForGitBash, resolvedBash } from 'aidd-shared/agent/tools/bash-runtime';
import { scrubSecrets } from 'aidd-shared/lib/secretScrubber';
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
	private readonly isStopping: (sessionId: string) => boolean;
	private readonly noProjectDirFor: (executionId: string) => Promise<null | string>;

	constructor(input: {
		activeShellProcesses: Map<string, Set<ReturnType<typeof Bun.spawn>>>;
		/** Injectable for tests; defaults to this platform's containment. */
		containment?: (requireContainment: boolean) => StepContainment;
		getAllowedRoots: () => readonly string[];
		/** Whether the session's stop was requested. Absent, no session is ever stopping. */
		isStopping?: (sessionId: string) => boolean;
		/**
		 * The no-project directory of a scheduled execution with no project, or null for any other
		 * (scheduled/noProjectDir.ts). Absent, no session gets the exception.
		 */
		noProjectDirFor?: (executionId: string) => Promise<null | string>;
	}) {
		this.activeShellProcesses = input.activeShellProcesses;
		this.containment = input.containment ?? stepContainment;
		this.getAllowedRoots = input.getAllowedRoots;
		this.isStopping = input.isStopping ?? (() => false);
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
		// The scheduler's own directory is judged first and physically, so a root that happens to
		// contain the data directory by spelling cannot wave a redirected one through (Roger #64663).
		const scheduled = await this.noProjectCwd(cwd, options.scheduledTaskExecutionId);
		const allowedRoots = this.getAllowedRoots();
		if (
			scheduled.kind === 'redirected' ||
			(scheduled.kind === 'other' && !allowedRoots.some((root) => pathIsInside(root, cwd)))
		) {
			return { errorMessage: 'Shell step cwd is outside allowed roots', ok: false };
		}
		// The scheduler's directory runs in exactly the path the guard checked and returned, never in
		// the step's own spelling of it, so the value checked is the value used (Roger #64683).
		const spawnCwd = scheduled.kind === 'own' ? scheduled.dir : cwd;
		const bash = resolvedBash();
		if ('error' in bash) return { errorMessage: bash.error, ok: false };
		const containment = this.containment(options.metadataOnly === true);
		const prepared = await containment.prepare([bash.path, '-lc', command]);
		if ('error' in prepared) {
			await containment.settle();
			return { errorMessage: `Shell step was not run: ${prepared.error}`, ok: false };
		}
		// Session Stop kills what it finds in the registry, so a stop that came while this command was
		// being prepared must be seen here. Nothing may wait between this check and the registration
		// below: a stop then either finds the process or is seen in time.
		if (this.isStopping(sessionId)) {
			await containment.settle();
			return { notStarted: true, ok: false };
		}

		const childProcess = Bun.spawn(prepared.argv, {
			cwd: spawnCwd,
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
		// Scrubbed whole, before the summary's tail cut can split a secret: both values are stored in
		// pipeline_step_results and the summary is the next step's prompt input.
		const out = scrubSecrets(stdout);
		const err = scrubSecrets(stderr);
		const summary = formatOutputSummary(out, err);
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
			errorMessage: exitCode === 0 ? undefined : err.trim() || `Command exited ${exitCode}`,
			exitCode,
			ok: exitCode === 0,
			outputSummary: `${summary}${stoppedNote}`,
		};
	}

	/**
	 * How `cwd` stands against the no-project directory of the scheduled execution this step's
	 * session belongs to. A session the scheduler started with no project works there, outside every
	 * root, but only while it stays inside the data directory where the filesystem leads: when the
	 * real-path guard refuses it, every step of that session is refused, whatever the roots allow.
	 * @param cwd The step's working directory.
	 * @param executionId The session's scheduled execution, when the server recorded one.
	 * @returns 'own' with the checked directory to run in for exactly that directory, 'redirected'
	 *   when it leads out through a link, and 'other' for any other directory or session, which the
	 *   allowed roots then judge.
	 */
	private async noProjectCwd(
		cwd: string,
		executionId: string | undefined,
	): Promise<{ dir: string; kind: 'own' } | { kind: 'other' } | { kind: 'redirected' }> {
		if (!executionId) return { kind: 'other' };
		let own: null | string;
		try {
			own = await this.noProjectDirFor(executionId);
		} catch {
			return { kind: 'redirected' };
		}
		return own !== null && samePath(canonicalProjectPath(cwd), own)
			? { dir: own, kind: 'own' }
			: { kind: 'other' };
	}
}
