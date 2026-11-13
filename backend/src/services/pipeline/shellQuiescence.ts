import { ChildProcessReaper, type ReapDiagnostic } from 'aidd-shared/lib/childProcessReaper';
import { isProcessAlive } from 'aidd-shared/lib/processTree';
import { jobForProcess, type ProcessJob } from 'aidd-shared/lib/windowsJob';

/**
 * A shell step is finished only when nothing it started is still running.
 *
 * The runner awaited the shell's own exit and called the step done. A command that starts a
 * detached child with ignored output and exits (`bun spawn.ts`, `nohup x &`, `start /b`) left that
 * child writing after the metadata-only step had already passed its write-boundary diff: a
 * delayed write outside `.aidd/` landed after the step recorded `completed` (audit
 * GIT-DESTRUCTIVE-SAFETY 1793588552).
 *
 * On Windows the shell is placed in a job object as soon as it starts, so every process it creates
 * joins the job and the job's own count says what is still running once the shell exits; anything
 * left is ended and the job confirmed empty. The orchestrator's process-tree reaper runs too, for a
 * child created in the moment before the job was assigned and for other platforms, where it is the
 * only tracker and links a descendant only through parents it saw alive. When the job can't be made
 * or emptied, or the reaper can't read the table, or a process survives, the step fails.
 */
export interface DescendantGuard {
	/** Start tracking the shell's descendants. */
	attach: (pid: number) => void;
	/** Stop survivors and report: the pids stopped, or why quiescence couldn't be established. */
	settle: () => Promise<{ error: string } | { stopped: number[] }>;
}

/** How long the tree gets to finish on its own before anything is ended. */
const DRAIN_GRACE_MS = 500;
/** How long ended processes get to be gone. */
const EMPTY_TIMEOUT_MS = 5_000;

async function settleJob(
	job: Promise<null | ProcessJob> | undefined,
): Promise<{ ended: number[] } | { error: string }> {
	if (job === undefined) return { ended: [] };
	const handle = await job;
	if (handle === null) return { error: 'the step could not be placed in a Windows job object' };
	try {
		return await handle.empty(DRAIN_GRACE_MS, EMPTY_TIMEOUT_MS);
	} finally {
		handle.close();
	}
}

export function reaperGuard(): DescendantGuard {
	let diagnostic: ReapDiagnostic | undefined;
	let job: Promise<null | ProcessJob> | undefined;
	const reaper = new ChildProcessReaper({
		// Dense at first, for a child made before the job was assigned. On Windows the job tracks
		// the rest, so it backs off to the orchestrator's ceiling; elsewhere it is the only tracker
		// and keeps sampling a probe (~30 ms) every 250 ms.
		initialIntervalMs: 20,
		intervalMs: process.platform === 'win32' ? 10_000 : 250,
		onReap: (reported) => {
			diagnostic = reported;
		},
	});
	return {
		attach: (pid) => {
			if (process.platform === 'win32') job = jobForProcess(pid);
			reaper.attach(pid);
		},
		settle: async () => {
			const fromJob = await settleJob(job);
			const reaped = await reaper.reap();
			if ('error' in fromJob) return { error: fromJob.error };
			if (diagnostic?.decided !== true) {
				return {
					error: 'could not read the process table to check for processes the step left running',
				};
			}
			const alive = reaped.filter((pid) => isProcessAlive(pid));
			if (alive.length > 0) {
				return {
					error: `processes the step left running survived cleanup: ${alive.join(', ')}`,
				};
			}
			return { stopped: [...new Set([...fromJob.ended, ...reaped])] };
		},
	};
}
