import { Database } from 'bun:sqlite';

import { wrapWebDatabase } from '../../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../../backend/src/db/migrate.ts';

// A migrated in-memory web database and a direct app_launches writer, shared by the app
// launcher tests so each can seed the rows it reconciles.

export function createDb() {
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	return { db: wrapWebDatabase(sqlite).db, sqlite };
}

export function insertLaunchRow(
	sqlite: Database,
	input: {
		command?: string;
		pid?: number;
		projectDir: string;
		startedAt: number;
		status: 'crashed' | 'running' | 'stopped';
		stoppedAt: null | number;
		updatedAt?: number;
	},
): void {
	sqlite
		.query(
			[
				'INSERT INTO app_launches',
				'(project_path, status, pid, started_at, stopped_at, command, updated_at)',
				'VALUES (?, ?, ?, ?, ?, ?, ?)',
			].join(' '),
		)
		.run(
			input.projectDir,
			input.status,
			input.pid ?? null,
			input.startedAt,
			input.stoppedAt,
			input.command ?? 'bun run start',
			input.updatedAt ?? Date.now(),
		);
}
