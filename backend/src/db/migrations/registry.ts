// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./sql.d.ts" />
import init0001 from './0001_baseline.sql' with { type: 'text' };
import init0002 from './0002_director_auto_launch_decision.sql' with { type: 'text' };
import init0003 from './0003_pipeline_step_attempt_identity.sql' with { type: 'text' };
import init0004 from './0004_director_json_constraints.sql' with { type: 'text' };
import init0005 from './0005_run_json_domain_constraints.sql' with { type: 'text' };
import init0006 from './0006_schedule_json_fk_constraints.sql' with { type: 'text' };
import init0007 from './0007_metrics_diary_constraints.sql' with { type: 'text' };
import init0008 from './0008_scheduled_directive_target.sql' with { type: 'text' };
import init0009 from './0009_system_metrics_timestamp_index.sql' with { type: 'text' };
import init0010 from './0010_runs_status_queued.sql' with { type: 'text' };
import init0011 from './0011_single_active_row_indexes.sql' with { type: 'text' };
import init0012 from './0012_runs_backend_substitution.sql' with { type: 'text' };
import init0013 from './0013_pipeline_session_stopping.sql' with { type: 'text' };
import init0014 from './0014_suggestions_finding_consolidation.sql' with { type: 'text' };
import init0015 from './0015_director_cycle_coverage.sql' with { type: 'text' };
import init0016 from './0016_runs_pid_start_id.sql' with { type: 'text' };
import init0017 from './0017_pipeline_step_failure_kind.sql' with { type: 'text' };
import init0018 from './0018_runs_worktree_merge_status.sql' with { type: 'text' };
import init0019 from './0019_pipeline_session_hold.sql' with { type: 'text' };
import init0020 from './0020_launcher_label.sql' with { type: 'text' };

/**
 * Migration definitions bundled at module load time.
 *
 * Each `.sql` file is imported with `{ type: 'text' }` so Bun statically embeds
 * its CONTENTS (as a string) into the bundle. Add new migrations by importing
 * the SQL file the same way and appending to the `migrations` array — never
 * `readFileSync` a dynamic path, since dynamic reads are not embedded.
 * The runner prepares and executes each statement separately: Bun's multi-statement exec()
 * can swallow runtime constraint failures and must not be used to apply migration scripts.
 *
 * Deliberately no top-level await here: under `bun test --parallel`
 * (`--isolate`), a consumer module could observe this module mid-evaluation and
 * crash with "Cannot access 'migrations' before initialization".
 */

interface MigrationDefinition {
	sql: string;
	version: string;
}

export const migrations: MigrationDefinition[] = [
	{
		sql: init0001,
		version: '0001_baseline',
	},
	{
		sql: init0002,
		version: '0002_director_auto_launch_decision',
	},
	{
		sql: init0003,
		version: '0003_pipeline_step_attempt_identity',
	},
	{
		sql: init0004,
		version: '0004_director_json_constraints',
	},
	{
		sql: init0005,
		version: '0005_run_json_domain_constraints',
	},
	{
		sql: init0006,
		version: '0006_schedule_json_fk_constraints',
	},
	{
		sql: init0007,
		version: '0007_metrics_diary_constraints',
	},
	{
		sql: init0008,
		version: '0008_scheduled_directive_target',
	},
	{
		sql: init0009,
		version: '0009_system_metrics_timestamp_index',
	},
	{
		sql: init0010,
		version: '0010_runs_status_queued',
	},
	{
		sql: init0011,
		version: '0011_single_active_row_indexes',
	},
	{
		sql: init0012,
		version: '0012_runs_backend_substitution',
	},
	{
		sql: init0013,
		version: '0013_pipeline_session_stopping',
	},
	{
		sql: init0014,
		version: '0014_suggestions_finding_consolidation',
	},
	{
		sql: init0015,
		version: '0015_director_cycle_coverage',
	},
	{
		sql: init0016,
		version: '0016_runs_pid_start_id',
	},
	{
		sql: init0017,
		version: '0017_pipeline_step_failure_kind',
	},
	{
		sql: init0018,
		version: '0018_runs_worktree_merge_status',
	},
	{
		sql: init0019,
		version: '0019_pipeline_session_hold',
	},
	{
		sql: init0020,
		version: '0020_launcher_label',
	},
];
