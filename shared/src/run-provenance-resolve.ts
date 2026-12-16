/**
 * Which aidd revision a run starts from, read with git (run-provenance clause 7).
 *
 * The probe runs git status, which runs whatever the repository configures (a core.fsmonitor
 * program, for one), and the backend awaits it before admitting a run, so it has a 10 s deadline:
 * past it the probe's whole process tree is stopped and the result is a failed probe, which the
 * provenance reads as unknown. It uses Bun.spawn, never node:child_process, because the listening
 * backend calls it and a node child on Windows inherits the HTTP listen socket and orphans the
 * port. It lives apart from run-provenance.ts, whose types the frontend imports, so that module
 * still typechecks without the Bun global.
 */
import { gitExecutable } from './lib/executables.ts';
import { stopProcessTree } from './lib/processTree.ts';
import {
	type AiddGitProbe,
	type AiddGitProbeResult,
	type AiddRunProvenance,
	readAiddVersion,
	unknownAiddRunProvenance,
} from './run-provenance.ts';
import { buildProjectCommandEnv } from './subprocess-env.ts';

// The version is read beside the revision, so a caller takes both from here.
export { readAiddVersion } from './run-provenance.ts';

/** How long one provenance git command may take before it is stopped. */
export const PROVENANCE_PROBE_TIMEOUT_MS = 10_000;

const FAILED_PROBE: AiddGitProbeResult = { exitCode: 1, stdout: '' };

/** `work`, or 'timeout' once `timeoutMs` passes first; the timer never outlives the wait. */
async function within<T>(work: Promise<T>, timeoutMs: number): Promise<'timeout' | T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<'timeout'>((resolve) => {
		timer = setTimeout(() => resolve('timeout'), timeoutMs);
	});
	try {
		return await Promise.race([work, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * One git command for the provenance, bounded by its deadline.
 * @param args - git's arguments.
 * @param cwd - The aidd installation.
 * @param timeoutMs - The deadline; tests shorten it.
 * @returns git's exit and stdout, or a failed probe when git is missing, can't start or overruns.
 */
export async function boundedGitProbe(
	args: readonly string[],
	cwd: string,
	timeoutMs = PROVENANCE_PROBE_TIMEOUT_MS,
): Promise<AiddGitProbeResult> {
	// Resolved inside its own try: gitExecutable throws ExecutableNotFoundError when no PATH entry
	// holds git, and a missing git is a failed probe, read as unknown provenance (Roger #55695).
	let git: string;
	try {
		git = gitExecutable();
	} catch {
		return FAILED_PROBE;
	}
	return await boundedCommand([git, ...args], cwd, timeoutMs);
}

/**
 * One command under the probe's deadline, which covers the whole of it, the exit and the output
 * together: a process the command started can keep its stdout open after the command itself has
 * exited (Roger #55676), and waiting on that would be the unbounded wait the deadline is for.
 * @param command - The command line, its program already resolved: gitExecutable() for a
 *   provenance probe, resolvedBash() for the wide-root guard probe (shell-wide-root-env.ts),
 *   process.execPath in the retained-pipe test.
 * @param cwd - Where it runs.
 * @param timeoutMs - The deadline.
 * @param env - Its environment; the project-command environment unless the caller gives its own.
 * @returns Its exit and stdout, or a failed probe when it can't start or overruns.
 */
export async function boundedCommand(
	command: readonly string[],
	cwd: string,
	timeoutMs: number,
	env: Record<string, string> = buildProjectCommandEnv(),
): Promise<AiddGitProbeResult> {
	let proc: ReturnType<typeof Bun.spawn>;
	try {
		proc = Bun.spawn([...command], {
			cwd,
			env,
			stderr: 'ignore',
			stdin: 'ignore',
			stdout: 'pipe',
			windowsHide: true,
		});
	} catch {
		// Bun.spawn throws, rather than exiting non-zero, when the program is missing.
		return FAILED_PROBE;
	}
	const stdout = new Response(proc.stdout as ReadableStream<Uint8Array>).text();
	const done = await within(Promise.all([proc.exited, stdout]), timeoutMs);
	if (done === 'timeout') {
		// A best effort: a process git started that has already left git's tree can't be found
		// from it, so the probe stops waiting whatever the stop reports.
		await stopProcessTree(proc.pid);
		return FAILED_PROBE;
	}
	const [exit, text] = done;
	return exit === 0 ? { exitCode: 0, stdout: text } : { exitCode: exit, stdout: '' };
}

/**
 * The aidd installation's version, revision and whether its tree is dirty, each null when it
 * can't be read.
 * @param rootDir - The aidd installation.
 * @param gitProbe - Runs one git command; tests inject one.
 * @returns The run's provenance.
 */
export async function resolveAiddRunProvenance(
	rootDir: string,
	gitProbe: AiddGitProbe = boundedGitProbe,
): Promise<AiddRunProvenance> {
	const aiddVersion = await readAiddVersion(rootDir);
	const revision = await gitProbe(['rev-parse', '--verify', 'HEAD'], rootDir);
	if (revision.exitCode !== 0) {
		return { ...unknownAiddRunProvenance, aiddVersion };
	}
	const aiddRevision = revision.stdout.trim();
	if (aiddRevision.length === 0) {
		return { ...unknownAiddRunProvenance, aiddVersion };
	}
	const status = await gitProbe(['status', '--porcelain', '--untracked-files=normal'], rootDir);
	return {
		aiddDirty: status.exitCode === 0 ? status.stdout.trim().length > 0 : null,
		aiddRevision,
		aiddVersion,
	};
}
