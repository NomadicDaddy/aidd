-- The recorded run process's start identity, stored beside its pid. Without it, a row pid that the
-- OS has since given to an unrelated process looks like the run, and Kill would signal that process
-- (audit-orchestrator-concurrency-1793600781). NULL for rows from before this column, and for runs
-- whose start identity couldn't be read; such a pid is never signalled.
ALTER TABLE runs ADD COLUMN pid_start_id TEXT;
