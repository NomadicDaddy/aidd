import { comparablePath } from 'aidd-shared/lib/comparablePath';
import { readHeldRuns } from 'aidd-shared/runs/held-runs';
import { heldWorktrees } from 'aidd-shared/runs/held-session';

/**
 * Why a held run's worktree is kept. Its git lock is the second guard, which removal enforces
 * separately.
 * @param runId The held run.
 * @returns The reason the reaper reports.
 */
export function keptHeldReason(runId: string): string {
	return `it is held for review (run ${runId}); only a person lands or drops it`;
}

/**
 * Whether this worktree, or its branch, is a held run's: named by a pin or an unfinished publication
 * in the repository, from any of its checkouts, or by the project's run ledger.
 * @param projectPath - The project's canonical checkout.
 * @param worktreePath - The run's worktree.
 * @param branch - The run's branch, when one was recorded.
 * @returns Why it is kept, or null when no hold names it. Throws when a pin or the ledger can't be
 * read, which the reaper treats as a reason to keep.
 */
export async function heldForReview(
	projectPath: string,
	worktreePath: string,
	branch: null | string,
): Promise<null | string> {
	const path = comparablePath(worktreePath);
	const pins = [...(await heldWorktrees(projectPath)), ...(await readHeldRuns(projectPath))];
	const held = pins.find(
		(pin) => comparablePath(pin.dir) === path || (branch !== null && pin.branch === branch),
	);
	return held === undefined ? null : keptHeldReason(held.runId);
}
