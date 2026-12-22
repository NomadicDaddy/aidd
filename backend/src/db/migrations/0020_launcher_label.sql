-- Who launched a run, as a label (remediation-20261219-run-launches-record-no-launcher).
-- `launcher` is 1 to 64 characters with no leading or trailing whitespace. `launcher_source`
-- says where the label came from: 'caller' when a caller of a launch route named it (a claim; the
-- panel can't verify a loopback caller), 'derived' when aidd recorded what started the run (a
-- schedule, a chain, a Director cycle). The two are NULL together for rows from before these
-- columns and for runs the panel didn't launch; nothing is back-filled.
-- The full rule (no control characters or line breaks, Unicode whitespace trimmed) is enforced
-- by parseLauncherLabel before any write. These CHECKs are a narrower backstop: the length, the
-- ASCII whitespace SQLite can name at the ends, and no NUL anywhere (read as bytes, since
-- length() and instr() on TEXT stop at the first NUL).
ALTER TABLE runs ADD COLUMN launcher TEXT
	CONSTRAINT ck_runs_launcher CHECK (
		launcher IS NULL OR (
			length(launcher) BETWEEN 1 AND 64
			AND launcher = trim(launcher, char(9, 10, 11, 12, 13, 32))
			AND instr(CAST(launcher AS BLOB), x'00') = 0
		)
	);
ALTER TABLE runs ADD COLUMN launcher_source TEXT
	CONSTRAINT ck_runs_launcher_source CHECK (
		(launcher_source IS NULL AND launcher IS NULL)
		OR (launcher_source IS NOT NULL AND launcher_source IN ('caller','derived') AND launcher IS NOT NULL)
	);
ALTER TABLE pipeline_sessions ADD COLUMN launcher TEXT
	CONSTRAINT ck_pipeline_sessions_launcher CHECK (
		launcher IS NULL OR (
			length(launcher) BETWEEN 1 AND 64
			AND launcher = trim(launcher, char(9, 10, 11, 12, 13, 32))
			AND instr(CAST(launcher AS BLOB), x'00') = 0
		)
	);
ALTER TABLE pipeline_sessions ADD COLUMN launcher_source TEXT
	CONSTRAINT ck_pipeline_sessions_launcher_source CHECK (
		(launcher_source IS NULL AND launcher IS NULL)
		OR (launcher_source IS NOT NULL AND launcher_source IN ('caller','derived') AND launcher IS NOT NULL)
	);
