import { readHeldRuns } from 'aidd-shared/runs/held-runs';
import { resolve } from 'node:path';

/**
 * Why a held run's worktree is kept, from the run ledger alone (its git lock is the second guard,
 * which removal enforces separately).
 * @param runId The held run.
 * @returns The reason the reaper reports.
 */
export function keptHeldReason(runId: string): string {
	return `it is held for review (run ${runId}); only a person lands or drops it`;
}

function samePath(a: string, b: string): boolean {
	const normalize = (path: string): string => {
		const slashed = resolve(path).replaceAll('\\', '/').replace(/\/+$/, '');
		return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
	};
	return normalize(a) === normalize(b);
}

/**
 * Whether the canonical run ledger names this worktree, or its branch, as a held run's.
 * @param projectPath - The project's canonical checkout.
 * @param worktreePath - The run's worktree.
 * @param branch - The run's branch, when one was recorded.
 * @returns Why it is kept, or null when no held entry names it. Throws when the ledger can't be
 * read, which the reaper treats as a reason to keep.
 */
export async function heldInLedger(
	projectPath: string,
	worktreePath: string,
	branch: null | string,
): Promise<null | string> {
	const held = (await readHeldRuns(projectPath)).find(
		(pin) => samePath(pin.dir, worktreePath) || (branch !== null && pin.branch === branch),
	);
	return held === undefined ? null : keptHeldReason(held.runId);
}
