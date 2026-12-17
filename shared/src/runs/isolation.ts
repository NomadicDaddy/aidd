// Which runs work in a worktree of their own. The CLI sets the worktree up, the launcher records it,
// and admission counts the run as isolated, so all three ask here.

const HOLDABLE_MODES: ReadonlySet<string> = new Set(['coding', 'directive', 'validate']);

/** Whether a run of this mode can keep its commits on its branch for review (`--hold`). */
export function canHold(mode: string): boolean {
	return HOLDABLE_MODES.has(mode);
}

/** Whether this run promised to leave the project alone, so it counts as no writer and takes no
 * checkout lease. A held read-only directive didn't: it still writes the hold's pin and records. */
export function leavesProjectAlone(run: {
	directiveReadonly?: boolean | undefined;
	worktreeHold?: boolean | undefined;
}): boolean {
	return run.directiveReadonly === true && run.worktreeHold !== true;
}

/** Whether a run leaves the project's own checkout alone while it works: a coding run given
 * `--worktree`, or a run in any holdable mode given `--worktree --hold`. */
export function worksInOwnWorktree(run: {
	hold: boolean;
	mode: string;
	worktree: boolean;
}): boolean {
	return run.worktree && (run.mode === 'coding' || (run.hold && canHold(run.mode)));
}
