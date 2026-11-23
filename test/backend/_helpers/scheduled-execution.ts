import type { Database } from 'bun:sqlite';
import type { ScheduledTaskProjectScope } from 'aidd-shared/contracts/scheduled-tasks';

/**
 * Inserts one scheduled task and one running execution of it with the given project scope, the
 * rows dispatch reads its trust from, and returns the execution id.
 * @param sqlite A migrated web database.
 * @param scope The project scope both rows record.
 * @returns The new execution's id.
 */
export function insertScheduledExecution(
	sqlite: Database,
	scope: ScheduledTaskProjectScope,
): string {
	const executionId = `exec_${crypto.randomUUID().slice(0, 8)}`;
	const taskId = `task_${executionId}`;
	const now = Date.now();
	const target = JSON.stringify({
		executionIntent: 'review-only',
		prompt: 'x',
		type: 'directive',
	});
	sqlite.run(
		`INSERT INTO scheduled_tasks
			(id, name, created_at, updated_at, schedule_kind, target_json, target_type, timezone, project_scope)
		VALUES (?, ?, ?, ?, 'once', ?, 'directive', 'UTC', ?)`,
		[taskId, taskId, now, now, target, scope],
	);
	sqlite.run(
		`INSERT INTO scheduled_task_executions
			(id, task_id, due_at, started_at, project_paths_json, target_json, trigger, project_scope, status)
		VALUES (?, ?, ?, ?, '[]', ?, 'manual', ?, 'running')`,
		[executionId, taskId, now, now, target, scope],
	);
	return executionId;
}
