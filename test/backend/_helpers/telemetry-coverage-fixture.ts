import { Database } from 'bun:sqlite';

import type { DbCommands } from '../../../backend/src/db/commands.ts';

import { wrapWebDatabase } from '../../../backend/src/db/client.ts';
import { TELEMETRY_COVERED_SINCE_KEY } from '../../../backend/src/db/commands/telemetryCoverage.ts';
import { migrateWebDatabase } from '../../../backend/src/db/migrate.ts';
import { GapJournal } from '../../../backend/src/services/telemetry/gapJournal.ts';
import { classifyItem, windowCoverage } from '../../../skills/catalog-usage/scripts/classify.ts';
import { unusedJournalPath } from './telemetry-journal.ts';

export const YEAR = 365 * 24 * 60 * 60 * 1000;
export const DAY = 24 * 60 * 60 * 1000;

/** A gap journal for a test that never needs one to hold anything; see unusedJournalPath. */
export function noJournal(): GapJournal {
	return new GapJournal(unusedJournalPath());
}

export function database(): { commands: DbCommands; sqlite: Database } {
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	return { commands: wrapWebDatabase(sqlite).commands, sqlite };
}

export function setting(sqlite: Database, key: string): null | string {
	const row = sqlite.query('SELECT value FROM settings WHERE key = ?').get(key) as null | {
		value: string;
	};
	return row?.value ?? null;
}

export function coveredSince(sqlite: Database): null | number {
	const value = setting(sqlite, TELEMETRY_COVERED_SINCE_KEY);
	return value === null ? null : Number(value);
}

export function insertInvocation(
	sqlite: Database,
	row: { completedAt: null | number; id: string; project?: string; startedAt: number },
): void {
	sqlite
		.query(
			"INSERT INTO invocation_events (id, project_name, project_path, resource_id, resource_name, resource_type, source, status, started_at, completed_at) VALUES (?, 'p', ?, 'feature-review', 'Feature review', 'skill', 'web', ?, ?, ?)",
		)
		.run(
			row.id,
			row.project ?? 'D:/applications/p',
			row.completedAt === null ? 'running' : 'completed',
			row.startedAt,
			row.completedAt,
		);
}

export const launch = {
	projectName: 'p',
	projectPath: 'D:/applications/p',
	resourceId: 'feature-review',
	resourceName: 'Feature review',
	resourceType: 'skill' as const,
	source: 'web' as const,
};

/** An unretired, unreferenced item with zero launches: the case a false zero would retire. */
export function retiresWhen(server: {
	coveredSince: null | number;
	windowStart: null | number;
}): boolean {
	const row = classifyItem(
		{ id: 'idle', kind: 'skill' },
		[],
		undefined,
		windowCoverage(90, server),
	);
	return row.disposition === 'candidate-for-retirement';
}
