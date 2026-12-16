-- Why a failed pipeline step failed, where that changes what may run next. 'write-boundary' means the
-- step, one of its hooks or its managed CLI run crossed the metadata-only .aidd/ write boundary, so
-- no retry, auto-fix or onFailure: continue may move past it, live or after a restart
-- (audit-git-destructive-safety-1793521887). NULL for rows from before this column and for every
-- other outcome, whose failure policy is unchanged. 'boundary-pending' marks an in-flight row whose
-- hook boundary check is owed, so a restart before the check fails the step as unverified.
ALTER TABLE pipeline_step_results ADD COLUMN failure_kind TEXT;
