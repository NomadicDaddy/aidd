import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';

import {
	derivedLauncher,
	LAUNCHER_MAX_LENGTH,
	parseLauncherLabel,
	storedLauncher,
} from 'aidd-shared/contracts/launcher';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import { pipelineSessions } from '../../backend/src/db/schema.ts';
import { requireCallerLauncher } from '../../backend/src/routes/launcherField.ts';
import { resumedLaunch } from '../../backend/src/services/pipeline/launchTarget.ts';

/**
 * The launcher label has one rule at two boundaries. The API refuses anything a reader could be
 * misled by; the database CHECK is the narrower backstop for a write that skips the API. These pin
 * both, including the cases where the two deliberately differ.
 */

const EMOJI = '\u{1F680}';

function refusal(value: unknown): string {
	const parsed = parseLauncherLabel(value);
	if (parsed.ok) throw new Error(`expected a refusal for ${JSON.stringify(value)}`);
	return parsed.reason;
}

describe('the launcher label at the API', () => {
	test('is required, and says so in words a caller can act on', () => {
		expect(refusal(undefined)).toContain('launcher is required');
		expect(refusal(null)).toContain('launcher is required');
		expect(refusal(7)).toContain('must be a string');
		expect(refusal('')).toContain('must not be blank');
		expect(refusal(' \t ')).toContain('must not be blank');
	});

	test('refuses control characters and line breaks anywhere in the label', () => {
		for (const bad of [
			'mid\u0000nul',
			'end-nul\u0000',
			'tab\tinside',
			'line\nfeed',
			'del\u007f',
			'c1\u0085',
			'ls\u2028',
			'ps\u2029',
		]) {
			expect(refusal(bad)).toContain('must not contain control characters or line breaks');
		}
	});

	test('counts code points, so 64 emoji fit and 65 do not', () => {
		expect(LAUNCHER_MAX_LENGTH).toBe(64);
		expect(parseLauncherLabel(EMOJI.repeat(64))).toEqual({ label: EMOJI.repeat(64), ok: true });
		expect(refusal(EMOJI.repeat(65))).toContain('must be at most 64 characters');
	});

	test('trims the label before it is stored', () => {
		expect(parseLauncherLabel('  nightly-agent  ')).toEqual({
			label: 'nightly-agent',
			ok: true,
		});
		expect(parseLauncherLabel('\u00a0hugo\u00a0')).toEqual({ label: 'hugo', ok: true });
	});

	test('a label a caller sends is the caller\u2019s claim, whatever it looks like', () => {
		// `schedule:7` is what aidd derives for a timer, but a caller who sends it is still a caller:
		// provenance comes from the code path, never from the label.
		expect(requireCallerLauncher('schedule:7')).toEqual({
			label: 'schedule:7',
			source: 'caller',
		});
		expect(() => requireCallerLauncher(undefined)).toThrow('launcher is required');
	});

	test('derived labels go through the same rule', () => {
		expect(derivedLauncher('chain:run_1')).toEqual({ label: 'chain:run_1', source: 'derived' });
		expect(() => derivedLauncher('x'.repeat(65))).toThrow();
	});

	test('a row with no launcher reads back as none, not as a guess', () => {
		expect(storedLauncher(null, null)).toBeNull();
		expect(storedLauncher('panel', 'caller')).toEqual({ label: 'panel', source: 'caller' });
	});
});

const TABLES = [
	{
		insert: "INSERT INTO runs (id, backend, mode, project_name, project_path, source, started_at, status) VALUES ('r', 'native', 'coding', 'p', 'd:/p', 'web', 1, 'completed')",
		table: 'runs',
	},
	{
		insert: "INSERT INTO pipeline_sessions (id, current_step_index, metadata_only, parameters_json, project_name, project_path, recipe_id, recipe_name, started_at, status, total_steps) VALUES ('r', 0, 0, '{}', 'p', 'd:/p', 'recipe', 'recipe', 1, 'completed', 1)",
		table: 'pipeline_sessions',
	},
];

function seeded(insert: string): Database {
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	sqlite.exec(insert);
	return sqlite;
}

function writes(sqlite: Database, table: string, launcher: null | string, source: null | string) {
	try {
		sqlite
			.query(`UPDATE ${table} SET launcher = ?, launcher_source = ? WHERE id = 'r'`)
			.run(launcher, source);
		return true;
	} catch {
		return false;
	}
}

describe('the launcher CHECK on a write that skips the API', () => {
	for (const { insert, table } of TABLES) {
		test(`${table} refuses what the database can see`, () => {
			const sqlite = seeded(insert);
			try {
				for (const bad of [
					'mid\u0000nul',
					'end-nul\u0000',
					'trailing-tab\t',
					EMOJI.repeat(65),
					'',
				]) {
					expect(writes(sqlite, table, bad, 'caller')).toBe(false);
				}
				// Source and label travel together, and only the two named sources exist.
				expect(writes(sqlite, table, 'panel', null)).toBe(false);
				expect(writes(sqlite, table, null, 'caller')).toBe(false);
				expect(writes(sqlite, table, 'panel', 'guessed')).toBe(false);
			} finally {
				sqlite.close();
			}
		});

		test(`${table} accepts what only the API refuses, and a row with no launcher`, () => {
			// The backstop is narrower on purpose: SQLite cannot name Unicode controls or NBSP, so
			// the API is where those are refused. A legacy row keeps NULL in both columns.
			const sqlite = seeded(insert);
			try {
				expect(writes(sqlite, table, EMOJI.repeat(64), 'caller')).toBe(true);
				expect(writes(sqlite, table, '\u00a0padded\u00a0', 'caller')).toBe(true);
				expect(writes(sqlite, table, 'mid\nline', 'derived')).toBe(true);
				expect(writes(sqlite, table, null, null)).toBe(true);
			} finally {
				sqlite.close();
			}
		});
	}
});

describe('a session resumed after a restart', () => {
	test('keeps the launcher it recorded, and names itself when it recorded none', async () => {
		const sqlite = new Database(':memory:');
		migrateWebDatabase(sqlite);
		const { db } = wrapWebDatabase(sqlite);
		try {
			sqlite.exec(TABLES[1]!.insert);
			sqlite.exec(TABLES[1]!.insert.replace("VALUES ('r'", "VALUES ('named'"));
			sqlite.exec(
				"UPDATE pipeline_sessions SET launcher = 'panel', launcher_source = 'caller' WHERE id = 'named'",
			);
			const rows = await db.select().from(pipelineSessions);
			const legacy = rows.find((row) => row.id === 'r')!;
			const named = rows.find((row) => row.id === 'named')!;
			// A session written before launchers existed: its new steps name the session they
			// belong to, as aidd's own record, and the session row itself is left as it was.
			expect(resumedLaunch(legacy).launcher).toEqual({
				label: 'pipeline-session:r',
				source: 'derived',
			});
			expect(resumedLaunch(named).launcher).toEqual({ label: 'panel', source: 'caller' });
			const after = (await db.select().from(pipelineSessions)).find((row) => row.id === 'r')!;
			expect([after.launcher, after.launcherSource]).toEqual([null, null]);
		} finally {
			sqlite.close();
		}
	});
});
