import { EXECUTION_HISTORY_MAX_AGE_MS } from 'aidd-shared/retention';

import { Database } from 'bun:sqlite';
import { lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { wrapWebDatabase } from '../../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../../backend/src/db/migrate.ts';
import { ChatSessionHolds } from '../../../backend/src/services/director/chatSessionHolds.ts';
import {
	type DirectorRetentionDeps,
	type DirectorRetentionResult,
	pruneDirectorHistory,
} from '../../../backend/src/services/retention/directorHistory.ts';
import { testTempDir } from '../../_helpers/temp.ts';
import { removeTempTree } from './remove-temp-tree.ts';

const DAY = 24 * 60 * 60 * 1_000;
/** The fixed clock every Director retention test sweeps at. */
export const now = Date.UTC(2027, 0, 1);
/** A day past the 365-day cutoff. */
export const old = now - EXECUTION_HISTORY_MAX_AGE_MS - DAY;
/** Well inside the retention window. */
export const recent = now - 10 * DAY;
/** Every file name a cycle leaves in the director folder, including a page past 999. */
export const ALL_KINDS = [
	'-context.json',
	'-fleet-summary.json',
	'-output.json',
	'-input-check.json',
	'-input-index.txt',
	'-input-001.txt',
	'-input-1000.txt',
];

const roots: string[] = [];

/** Removes every temp root the fixtures made; call from afterEach. */
export async function removeFixtureRoots(): Promise<void> {
	for (const root of roots.splice(0)) await removeTempTree(root);
}

type Value = null | number | string;

/** A migrated in-memory panel database with foreign keys on, a data folder and row helpers. */
export async function directorRetentionFixture() {
	const root = await testTempDir('aidd-retention-director-');
	roots.push(root);
	const dataDir = join(root, 'data');
	await mkdir(join(dataDir, 'director'), { recursive: true });
	const sqlite = new Database(':memory:');
	sqlite.run('PRAGMA foreign_keys = ON;');
	migrateWebDatabase(sqlite);
	const { commands, db } = wrapWebDatabase(sqlite);
	const q = (sql: string, ...args: Value[]) => sqlite.query(sql).run(...args);
	const one = (sql: string, ...args: string[]) => sqlite.query(sql).get(...args);
	q('INSERT INTO director_profiles (id, created_at, updated_at) VALUES (?, ?, ?)', 'p', old, old);
	return {
		cycle: (
			id: string,
			status: string,
			completedAt: null | number,
			state: null | string = null,
		) =>
			q(
				'INSERT INTO director_cycles (id, status, started_at, completed_at, auto_launch_state) VALUES (?, ?, ?, ?, ?)',
				id,
				status,
				old,
				completedAt,
				state,
			),
		commands,
		dataDir,
		db,
		files: async (cycleId: string, names: string[]) => {
			for (const name of names)
				await writeFile(join(dataDir, 'director', `${cycleId}${name}`), 'x');
		},
		message: (id: string, sessionId: string, cycleId: null | string) =>
			q(
				"INSERT INTO director_chat_messages (id, session_id, role, content, created_at, cycle_id) VALUES (?, ?, 'system', 'c', ?, ?)",
				id,
				sessionId,
				old,
				cycleId,
			),
		one,
		q,
		session: (id: string, updatedAt: number) =>
			q(
				"INSERT INTO director_chat_sessions (id, profile_id, title, created_at, updated_at) VALUES (?, 'p', 't', ?, ?)",
				id,
				old,
				updatedAt,
			),
		sqlite,
		suggestion: (id: string, cycleId: string, status: string) =>
			q(
				"INSERT INTO suggestions (id, cycle_id, created_at, description, reasoning, risk_level, status, task_type, title) VALUES (?, ?, ?, 'd', 'r', 'LOW', ?, 'stale_project', 't')",
				id,
				cycleId,
				old,
				status,
			),
	};
}

/** Sweeps a fixture at `now` with its own hold registry and the real file system, unless overridden. */
export function sweepDirector(
	f: Awaited<ReturnType<typeof directorRetentionFixture>>,
	overrides: Partial<DirectorRetentionDeps> = {},
): Promise<DirectorRetentionResult> {
	return pruneDirectorHistory(f.db, f.dataDir, now, {
		holds: new ChatSessionHolds(),
		inspect: async (path) => await lstat(path),
		list: async (dir) => await readdir(dir),
		removeFile: async (path) => await rm(path),
		...overrides,
	});
}

/** Adds an expired, completed scheduled-task occurrence (and its task, the first time). */
export function addExpiredOccurrence(
	f: Awaited<ReturnType<typeof directorRetentionFixture>>,
	id: string,
): void {
	f.q(
		"INSERT OR IGNORE INTO scheduled_tasks (id, name, schedule_kind, target_json, target_type, timezone, created_at, updated_at) VALUES ('t', 'n', 'once', '{}', 'skill', 'UTC', ?, ?)",
		old,
		old,
	);
	f.q(
		"INSERT INTO scheduled_task_executions (id, task_id, status, due_at, started_at, completed_at, project_paths_json, target_json, trigger) VALUES (?, 't', 'completed', ?, ?, ?, '[]', '{}', 'scheduled')",
		id,
		old,
		old,
		old,
	);
}
