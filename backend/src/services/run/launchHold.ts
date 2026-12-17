import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import { readGitHead } from 'aidd-shared/lib/gitHead';
import { canHold } from 'aidd-shared/runs/isolation';

import type { WebRunMode } from '../../types.ts';

import { HttpError } from '../errors.ts';

/** A run whose commits stay on a branch for review. Only the server sets it, never a request body's
 * extra arguments. */
export interface RunHold {
	/** The hold an earlier step of the session made, which this run joins. */
	pin?: HeldRunPin;
	/** The pipeline session the hold stays open to; absent for a run on its own. */
	sessionId?: string;
}

/**
 * The flags that make a run hold its branch, and join the session's hold when there is one.
 * @param hold The run's hold, if it has one.
 * @returns The CLI arguments, empty without a hold.
 */
export function holdArgs(hold: RunHold | undefined): string[] {
	if (hold === undefined) return [];
	const { pin, sessionId } = hold;
	return [
		'--hold',
		...(sessionId === undefined ? [] : ['--hold-session', sessionId]),
		...(pin === undefined ? [] : ['--hold-run', pin.runId]),
	];
}

/**
 * Whether a launch gets a worktree of its own. A hold always does, whatever `web.useWorktrees` says,
 * and is refused here when it can't: run in the live tree it would put its work on main. Otherwise
 * isolation is config-gated and only meaningful for coding runs (director runs write to
 * data/director, not the project tree).
 *
 * A project with no commit of its own (none at all, or only a parent repository's) has nothing to
 * branch from, and the CLI runs it in the live tree; leaving --worktree off keeps the queued command
 * honest, since admission counts a run as isolated from that flag. readGitHead is the CLI's own
 * check, so the two cannot disagree.
 * @param run What is being launched.
 * @param run.hold The run's hold, if it has one.
 * @param run.mode Its mode.
 * @param run.projectDir Its project.
 * @param run.useWorktrees The `web.useWorktrees` setting.
 * @returns Whether to pass --worktree.
 */
export async function launchesInWorktree(run: {
	hold: RunHold | undefined;
	mode: WebRunMode;
	projectDir: string;
	useWorktrees: boolean;
}): Promise<boolean> {
	const { hold, mode, projectDir, useWorktrees } = run;
	if (hold === undefined)
		return useWorktrees && mode === 'coding' && (await readGitHead(projectDir)) !== undefined;
	if (!canHold(mode))
		throw new HttpError(`This ${mode} run can't hold its work for review.`, 400);
	if ((await readGitHead(projectDir)) === undefined)
		throw new HttpError(`${projectDir} has no commit to hold work from.`, 400);
	return true;
}
