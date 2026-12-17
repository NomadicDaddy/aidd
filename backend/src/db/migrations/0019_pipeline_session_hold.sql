-- Whether a pipeline session keeps its steps' work on one held branch, and whether a step may still
-- start (worktree-hold-launch-and-recipe-steps). 'open' while the session works. 'closing' from the
-- write that ends it, or from the failed step that does: no run of it is queued or admitted after
-- that, a web restart finishes it and never resumes it, and closing its pin is retried. 'closed'
-- once its pin no longer names it. NULL for a session that doesn't hold and for rows from before
-- this column.
ALTER TABLE pipeline_sessions ADD COLUMN hold TEXT
	CONSTRAINT ck_pipeline_sessions_hold CHECK (
		hold IS NULL OR hold IN ('closed','closing','open')
	);
