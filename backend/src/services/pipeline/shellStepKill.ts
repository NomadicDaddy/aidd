import { holdChild } from 'aidd-shared/lib/processHold';
import { stopOwned } from 'aidd-shared/lib/processStop';
import { captureDescendants } from 'aidd-shared/lib/processTree';

import { STEP_CLEANUP_TIMEOUT_MS } from './constants.ts';

type ShellProcess = ReturnType<typeof Bun.spawn>;

/**
 * Kills a session's shell steps outright: they have no iteration boundary to stop at.
 *
 * A shell stopped while it is still starting can lose the race with its own command. Git Bash's
 * launcher starts the real bash, which forks the command between the reading of the process list
 * and the kill itself; the command survives as an orphan holding the step's output pipe open, so
 * the step never returns and its session never finishes stopping. stopOwned reads the list again
 * after each kill for that reason, and any process the runner still holds afterwards gets a second
 * sweep. The shell is held throughout, so its number still names it when that sweep runs.
 * @param processes The session's tracked shell processes.
 * @param stillHeld Whether the runner is still waiting on a process (its output not yet closed).
 */
export async function killShellProcesses(
	processes: readonly ShellProcess[],
	stillHeld: (childProcess: ShellProcess) => boolean,
): Promise<void> {
	const shells = await Promise.all(
		processes.map(async (childProcess) => ({
			childProcess,
			held: await holdChild(childProcess.pid),
		})),
	);
	try {
		const sweeps: (() => Promise<unknown>)[] = [];
		for (const { childProcess, held } of shells) {
			if (held !== null) {
				const tree = [held.identity, ...(await captureDescendants(held.identity))];
				await stopOwned(tree);
				sweeps.push(async () => stillHeld(childProcess) && (await stopOwned(tree)));
			}
			childProcess.kill();
		}
		await Promise.allSettled(
			processes.map((childProcess) =>
				Promise.race([childProcess.exited, Bun.sleep(STEP_CLEANUP_TIMEOUT_MS)]),
			),
		);
		for (const sweep of sweeps) await sweep();
	} finally {
		for (const { held } of shells) held?.release();
	}
}
