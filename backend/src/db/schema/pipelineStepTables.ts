import { sql } from 'drizzle-orm';
import {
	check,
	foreignKey,
	index,
	integer,
	sqliteTable,
	text,
	uniqueIndex,
} from 'drizzle-orm/sqlite-core';

import { pipelineSessions, runs } from './runsTables.ts';

/** The persisted boundary states a pipeline step row may carry; see failureKind below. */
export type StepFailureKind = 'boundary-pending' | 'write-boundary';

export const pipelineStepResults = sqliteTable(
	'pipeline_step_results',
	{
		// Attempt identity, written by stepRunner (ordinary dispatch) and autoFixRunner (the
		// remediation launched between two of them). Both NULL on rows that are not attempts —
		// hook rows, skipped steps — and on every row written before 0003. NULL is "no persisted
		// attempt identity", never attempt zero: the report falls back to structural grouping
		// rather than fabricating an ordinal for it.
		attemptKind: text('attempt_kind'),
		attemptNumber: integer('attempt_number'),
		completedAt: integer('completed_at'),
		depth: integer('depth').notNull().default(0),
		displayOrder: integer('display_order').notNull(),
		durationMs: integer('duration_ms'),
		errorMessage: text('error_message'),
		exitCode: integer('exit_code'),
		// Why a failed step failed, where that changes what may run next (0017). 'write-boundary': the
		// step, a hook or its managed CLI run crossed the metadata-only .aidd/ write boundary, so no
		// retry, auto-fix or onFailure: continue may move past it, live or after a restart. NULL for
		// every other failure and every other status (audit-git-destructive-safety-1793521887).
		// 'boundary-pending' is set on an in-flight row while one of its hooks' boundary checks is owed,
		// and cleared once the check passes, so a restart in between fails the step as unverified.
		failureKind: text('failure_kind').$type<StepFailureKind>(),
		id: text('id').primaryKey(),
		outputSummary: text('output_summary'),
		parentStepResultId: text('parent_step_result_id'),
		phase: text('phase').notNull().default('step'),
		runId: text('run_id'),
		sequenceNumber: integer('sequence_number').notNull(),
		sessionId: text('session_id').notNull(),
		startedAt: integer('started_at'),
		status: text('status').notNull().default('queued'),
		stepDefinitionId: text('step_definition_id'),
		stepName: text('step_name').notNull(),
		stepType: text('step_type').notNull(),
	},
	(table) => [
		uniqueIndex('idx_pipeline_step_results_display_order').on(
			table.sessionId,
			table.displayOrder,
		),
		index('idx_pipeline_step_results_parent_step_result_id').on(table.parentStepResultId),
		index('idx_pipeline_step_results_run_id').on(table.runId),
		index('idx_pipeline_step_results_session_id').on(table.sessionId),
		foreignKey({
			columns: [table.runId],
			foreignColumns: [runs.id],
			name: 'fk_pipeline_step_results_run_id_runs',
		}).onDelete('set null'),
		foreignKey({
			columns: [table.sessionId],
			foreignColumns: [pipelineSessions.id],
			name: 'fk_pipeline_step_results_session_id_pipeline_sessions',
		}).onDelete('cascade'),
		foreignKey({
			columns: [table.parentStepResultId],
			foreignColumns: [table.id],
			name: 'fk_pipeline_step_results_parent_step_result_id_pipeline_step_results',
		}).onDelete('cascade'),
		check(
			'ck_pipeline_step_results_status',
			sql`${table.status} IN ('completed','failed','queued','running','skipped','stopped')`,
		),
		check(
			'ck_pipeline_step_results_phase',
			sql`${table.phase} IN ('post-hook','pre-hook','step')`,
		),
		check(
			'ck_pipeline_step_results_step_type',
			sql`${table.stepType} IN ('aidd-cli','hook','skill','recipe-ref','shell')`,
		),
		check(
			'ck_pipeline_step_results_attempt_number',
			sql`${table.attemptNumber} IS NULL OR ${table.attemptNumber} >= 1`,
		),
		check(
			'ck_pipeline_step_results_attempt_kind',
			sql`${table.attemptKind} IS NULL OR ${table.attemptKind} IN ('auto-fix','ordinary')`,
		),
	],
);
