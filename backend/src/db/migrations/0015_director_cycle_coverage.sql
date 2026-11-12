-- What a completed Director cycle's agent is known to have read of the fleet summary:
-- 'pages_complete' (a CLI agent echoed every page token in order), 'pages_partial' (fewer, wrong
-- or none), or 'inline' (Direct AI was sent the whole summary; delivery, not proof of reading).
-- NULL for cycles from before paging, and for running or failed cycles.
ALTER TABLE director_cycles ADD COLUMN input_coverage TEXT
	CHECK (input_coverage IS NULL OR input_coverage IN ('inline', 'pages_complete', 'pages_partial'));
