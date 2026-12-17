-- How a worktree run's worktree resolved, from the run's terminal heartbeat. 'held' means a --hold
-- run kept its commits on its branch in a locked worktree for review: it waits for a person
-- whatever its stop reason, so no retry or auto-fix may relaunch it from main
-- (worktree-run-holds-branch-for-review). NULL for rows from before this column and for runs
-- without a worktree.
ALTER TABLE runs ADD COLUMN worktree_merge_status TEXT
	CONSTRAINT ck_runs_worktree_merge_status CHECK (
		worktree_merge_status IS NULL OR worktree_merge_status IN
			('blocked','conflict','discarded','held','merged','noop','refused','withheld')
	);
