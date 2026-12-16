import { eq } from 'drizzle-orm';

import type { QueriesContext } from './queryContracts.ts';

import { withSqliteRetry } from '../../db/retry.ts';
import { runs } from '../../db/schema.ts';
import { keptWorktreeNote, reapRunWorktree } from './worktreeReap.ts';

/** The fields of a run row the dead-run cleanup reads. */
export interface DeadRunWorktree {
	id: string;
	projectPath: string;
	worktreeBranch: null | string;
	worktreePath: null | string;
}

/**
 * Reap a dead run's worktree after its row is failed. When the reaper keeps anything, the row's
 * error message, which the panel shows, gains where it is, on which branch and why.
 * @param ctx - The backend's query context.
 * @param run - The dead run.
 * @param errorMessage - The error message the row was just failed with.
 * @returns The row's error message as saved, for the caller's broadcast.
 */
export async function reapDeadRunWorktree(
	ctx: QueriesContext,
	run: DeadRunWorktree,
	errorMessage: string,
): Promise<string> {
	if (!run.worktreePath) return errorMessage;
	const outcome = await reapRunWorktree(run.projectPath, run.worktreePath, run.worktreeBranch);
	if (outcome.kind === 'removed') return errorMessage;
	const saved = `${errorMessage}${keptWorktreeNote(outcome)}`;
	await withSqliteRetry(
		() => ctx.db.update(runs).set({ errorMessage: saved }).where(eq(runs.id, run.id)),
		{ label: 'run.reapDeadRunWorktree.kept' },
	);
	return saved;
}
