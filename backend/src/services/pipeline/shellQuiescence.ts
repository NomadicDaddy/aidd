import { ChildProcessReaper, type ReapDiagnostic } from 'aidd-shared/lib/childProcessReaper';
import { CONTAINED_LAUNCHER, type LaunchResult } from 'aidd-shared/lib/containedLauncher';
import { findSurvivors } from 'aidd-shared/lib/processSurvivors';
import { createNamedJob, type ProcessJob } from 'aidd-shared/lib/windowsJob';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A shell step is finished only when nothing it started is still running.
 *
 * The runner awaited the shell's own exit and called the step done, so a command that started a
 * detached child and exited left that child writing after a metadata-only step had passed its
 * write-boundary diff (cli-write-allowlist-guard clause 9). Containment is now set up before
 * the command starts, by a launcher that contains itself (containedLauncher.ts): a named job on
 * Windows, a child subreaper on Linux. Elsewhere no containment can be established, so a
 * metadata-only step refuses to run, and any other step falls back to sampling the process table,
 * which can miss a child whose parent exits between samples.
 */
export type Settled = { error: string } | { stopped: number[] };

export interface StepContainment {
	/** Called with the spawned process; the sampling fallback tracks from it. */
	attach: (pid: number) => void;
	/** The argv to spawn instead of `command`, or why the step must not run. */
	prepare: (command: string[]) => Promise<{ argv: string[] } | { error: string }>;
	/** After the spawned process exits: what was stopped, or why it can't be called quiet. */
	settle: () => Promise<Settled>;
}

const DRAIN_GRACE_MS = 500;
const EMPTY_TIMEOUT_MS = 5_000;

function readResult(path: string): LaunchResult | null {
	if (!existsSync(path)) return null;
	try {
		return JSON.parse(readFileSync(path, 'utf8')) as LaunchResult;
	} catch {
		return null;
	} finally {
		rmSync(path, { force: true });
	}
}

function launched(path: string): { error: string } | { result: LaunchResult } {
	const result = readResult(path);
	if (result === null) return { error: 'the contained launcher reported nothing' };
	if (result.setupError !== undefined) return { error: result.setupError };
	return { result };
}

function launcherContainment(platform: 'linux' | 'win32'): StepContainment {
	const resultPath = join(tmpdir(), `aidd-step-${randomUUID()}.json`);
	let job: null | ProcessJob = null;
	return {
		attach: () => {},
		prepare: async (command) => {
			const base = [process.execPath, CONTAINED_LAUNCHER, '--result', resultPath];
			if (platform === 'linux') return { argv: [...base, '--subreaper', '--', ...command] };
			const name = `aidd-step-${randomUUID()}`;
			job = await createNamedJob(name);
			if (job === null) return { error: 'the step could not be given a Windows job object' };
			return { argv: [...base, '--job', name, '--', ...command] };
		},
		settle: async () => {
			const outcome = launched(resultPath);
			const fromJob =
				job === null ? { ended: [] } : await job.empty(DRAIN_GRACE_MS, EMPTY_TIMEOUT_MS);
			job?.close();
			if ('error' in outcome) return outcome;
			if ('error' in fromJob) return fromJob;
			if (!outcome.result.quiet) {
				return { error: 'processes the step left running survived being ended' };
			}
			return { stopped: [...new Set([...outcome.result.stopped, ...fromJob.ended])] };
		},
	};
}

/**
 * Sampling only: not containment, so never used for a metadata-only step.
 * @returns A containment whose settle reaps what the sampler linked.
 */
function samplingContainment(): StepContainment {
	let diagnostic: ReapDiagnostic | undefined;
	const reaper = new ChildProcessReaper({
		initialIntervalMs: 20,
		intervalMs: 250,
		onReap: (reported) => {
			diagnostic = reported;
		},
	});
	return {
		attach: (pid) => reaper.attach(pid),
		prepare: async (command) => ({ argv: command }),
		settle: async () => {
			const stopped = await reaper.reap();
			if (diagnostic?.decided !== true) {
				return {
					error: 'could not read the process table to check for processes left running',
				};
			}
			const alive = await findSurvivors(reaper.trackedProcesses());
			if (alive.length > 0)
				return { error: `processes survived cleanup: ${alive.join(', ')}` };
			return { stopped };
		},
	};
}

/**
 * The containment for one step on this platform.
 * @param requireContainment True for a metadata-only step, which must not run uncontained.
 * @param platform The platform to contain for; tests name one.
 * @returns The launcher on Windows and Linux; elsewhere sampling, or a refusal when required.
 */
export function stepContainment(
	requireContainment: boolean,
	platform: NodeJS.Platform = process.platform,
): StepContainment {
	if (platform === 'win32' || platform === 'linux') return launcherContainment(platform);
	if (!requireContainment) return samplingContainment();
	return {
		attach: () => {},
		prepare: async () => ({
			error: `a metadata-only shell step can't be contained on ${platform}, so it is not run`,
		}),
		settle: async () => ({ stopped: [] }),
	};
}
