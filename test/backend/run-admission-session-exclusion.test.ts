import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';

// Queued runs were promoted by counting runs alone, so an unrelated coding run in the live tree
// was admitted beside a running pipeline session in the same project, with both writing to one
// checkout (run-admission-queue clause 15). Session admission already refused a project with an
// active run; run admission now refuses the reciprocal case.

const PROJECT = '/proj/a';

function setup() {
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	const { commands } = wrapWebDatabase(sqlite);
	const session = (id: string, status: string, projectPath = PROJECT) =>
		sqlite.run(
			'INSERT INTO pipeline_sessions (id, parameters_json, project_name, project_path, recipe_id, recipe_name, started_at, status, total_steps, current_step_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
			[id, '{}', 'proj', projectPath, 'recipe', 'Recipe', 1, status, 1, 0],
		);
	const promote = async (
		id: string,
		options: { isolated?: boolean; pipelineSessionId?: string; projectPath?: string } = {},
	) => {
		await commands.insertQueuedRun({
			values: {
				backend: 'native',
				id,
				mode: 'coding',
				projectName: 'proj',
				projectPath: options.projectPath ?? PROJECT,
				source: 'web',
				startedAt: Date.now(),
				...(options.isolated === true
					? { commandArgsJson: JSON.stringify(['--worktree']) }
					: {}),
				...(options.pipelineSessionId === undefined
					? {}
					: { pipelineSessionId: options.pipelineSessionId }),
			},
		});
		return (
			await commands.promoteOldestQueuedRun({
				admittedAt: Date.now(),
				dataDir: '/data',
				maxConcurrentRuns: 10,
				maxConcurrentRunsPerProject: 1,
				occupiedCheckouts: [],
			})
		).kind;
	};
	const statusOf = (id: string) =>
		(sqlite.query('SELECT status FROM runs WHERE id = ?').get(id) as { status: string }).status;
	return { promote, session, sqlite, statusOf };
}

describe('a run is not admitted into a checkout an active pipeline session owns', () => {
	for (const status of ['queued', 'running', 'stopping']) {
		test(`an unrelated live-tree writer waits while a session is ${status}`, async () => {
			const { promote, session, sqlite, statusOf } = setup();
			try {
				session('pipe_1', status);
				expect(await promote('run_1')).toBe('none');
				expect(statusOf('run_1')).toBe('queued');
			} finally {
				sqlite.close();
			}
		});
	}

	test("the session's own child is admitted", async () => {
		const { promote, session, sqlite, statusOf } = setup();
		try {
			session('pipe_1', 'running');
			expect(await promote('run_child', { pipelineSessionId: 'pipe_1' })).toBe('promoted');
			expect(statusOf('run_child')).toBe('running');
		} finally {
			sqlite.close();
		}
	});

	test('an isolated run, and a run in another project, are admitted', async () => {
		const { promote, session, sqlite } = setup();
		try {
			session('pipe_1', 'running');
			expect(await promote('run_isolated', { isolated: true })).toBe('promoted');
			expect(await promote('run_other', { projectPath: '/proj/b' })).toBe('promoted');
		} finally {
			sqlite.close();
		}
	});

	test('the waiting run is admitted once the session ends', async () => {
		const { promote, session, sqlite, statusOf } = setup();
		try {
			session('pipe_1', 'running');
			expect(await promote('run_1')).toBe('none');
			sqlite.run("UPDATE pipeline_sessions SET status = 'completed' WHERE id = 'pipe_1'");
			expect(await promote('run_2')).toBe('promoted');
			// FIFO: the run that waited is the one admitted.
			expect(statusOf('run_1')).toBe('running');
			expect(statusOf('run_2')).toBe('queued');
		} finally {
			sqlite.close();
		}
	});
});
