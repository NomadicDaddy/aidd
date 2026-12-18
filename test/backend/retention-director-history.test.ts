import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { ChatSessionHolds } from '../../backend/src/services/director/chatSessionHolds.ts';
import { sweepRetention } from '../../backend/src/services/retention/cleanup.ts';
import {
	ALL_KINDS,
	directorRetentionFixture,
	now,
	old,
	recent,
	removeFixtureRoots,
	sweepDirector,
} from './_helpers/director-retention-fixture.ts';

const none = { chatSessions: 0, cycleFiles: 0, cycles: 0, scheduledExecutions: 0 };
const ids = (rows: unknown[]) => (rows as { id: string }[]).map((row) => row.id);

afterEach(removeFixtureRoots);

describe('Director and scheduled history retention', () => {
	test('removes expired terminal cycles with their suggestions and files, and keeps the rest', async () => {
		const f = await directorRetentionFixture();
		f.cycle('done', 'completed', old, 'finalized');
		f.cycle('failed', 'failed', old);
		f.cycle('recent', 'completed', recent);
		f.cycle('running', 'running', null);
		f.cycle('owed', 'completed', old, 'pending');
		f.cycle('claimed', 'completed', old, 'processing');
		f.cycle('launching', 'completed', old, 'finalized');
		f.suggestion('s-done', 'done', 'pending');
		f.suggestion('s-launching', 'launching', 'launching');
		f.session('live', recent);
		f.message('m-done', 'live', 'done');
		f.q(
			"INSERT INTO runs (id, project_path, project_name, backend, mode, status, started_at, completed_at, director_cycle_id) VALUES ('r-done', 'D:/applications/x', 'x', 'native', 'director', 'completed', ?, ?, 'done')",
			recent,
			recent,
		);
		await f.files('done', ALL_KINDS);
		await f.files('done', ['-input-01.txt', 'x-output.json']);
		await f.files('recent', ['-output.json']);
		await mkdir(join(f.dataDir, 'director', 'chat-work'));
		await writeFile(join(f.dataDir, 'director', 'chat-work', 'done-output.json'), 'x');
		await mkdir(join(f.dataDir, 'director', 'failed-context.json'));

		expect(await sweepDirector(f)).toEqual({ ...none, cycleFiles: 7, cycles: 2 });
		expect(ids(f.sqlite.query('SELECT id FROM director_cycles ORDER BY id').all())).toEqual([
			'claimed',
			'launching',
			'owed',
			'recent',
			'running',
		]);
		expect(f.one('SELECT id FROM suggestions WHERE id = ?', 's-done')).toBeNull();
		expect(
			f.one('SELECT cycle_id AS c FROM director_chat_messages WHERE id = ?', 'm-done'),
		).toEqual({
			c: null,
		});
		expect(f.one('SELECT director_cycle_id AS c FROM runs WHERE id = ?', 'r-done')).toEqual({
			c: null,
		});
		for (const kind of ALL_KINDS)
			expect(existsSync(join(f.dataDir, 'director', `done${kind}`))).toBe(false);
		for (const kept of [
			'done-input-01.txt',
			'donex-output.json',
			'recent-output.json',
			'chat-work/done-output.json',
			'failed-context.json',
		])
			expect(existsSync(join(f.dataDir, 'director', kept))).toBe(true);
		expect(await sweepDirector(f)).toEqual(none);
		f.sqlite.close();
	});

	test('removes expired terminal scheduled occurrences only', async () => {
		const f = await directorRetentionFixture();
		f.q(
			"INSERT INTO scheduled_tasks (id, name, schedule_kind, target_json, target_type, timezone, created_at, updated_at) VALUES ('t', 'n', 'once', '{}', 'skill', 'UTC', ?, ?)",
			old,
			old,
		);
		const execution = (id: string, status: string, completedAt: null | number) =>
			f.q(
				"INSERT INTO scheduled_task_executions (id, task_id, status, due_at, started_at, completed_at, project_paths_json, target_json, trigger) VALUES (?, 't', ?, ?, ?, ?, '[]', '{}', 'scheduled')",
				id,
				status,
				old,
				old,
				completedAt,
			);
		execution('a', 'completed', old);
		execution('b', 'completed_with_failures', old);
		execution('c', 'failed', old);
		execution('d', 'skipped', old);
		execution('queued', 'queued', null);
		execution('fresh', 'completed', recent);
		f.cycle('linked', 'completed', recent);
		f.q("UPDATE director_cycles SET scheduled_task_execution_id = 'a' WHERE id = 'linked'");

		expect((await sweepDirector(f)).scheduledExecutions).toBe(4);
		expect(
			ids(f.sqlite.query('SELECT id FROM scheduled_task_executions ORDER BY id').all()),
		).toEqual(['fresh', 'queued']);
		expect(
			f.one(
				'SELECT scheduled_task_execution_id AS e FROM director_cycles WHERE id = ?',
				'linked',
			),
		).toEqual({ e: null });
		f.sqlite.close();
	});

	test('removes idle chat sessions with their messages, never a held one', async () => {
		const f = await directorRetentionFixture();
		f.session('idle', old);
		f.session('held', old);
		f.session('fresh', recent);
		f.message('m-idle', 'idle', null);
		const holds = new ChatSessionHolds();
		const release = holds.hold('held');

		expect((await sweepDirector(f, { holds })).chatSessions).toBe(1);
		expect(f.one('SELECT id FROM director_chat_messages WHERE id = ?', 'm-idle')).toBeNull();
		expect(f.one('SELECT id FROM director_chat_sessions WHERE id = ?', 'held')).toEqual({
			id: 'held',
		});
		release?.();
		expect((await sweepDirector(f, { holds })).chatSessions).toBe(1);
		expect(f.one('SELECT id FROM director_chat_sessions WHERE id = ?', 'fresh')).toEqual({
			id: 'fresh',
		});
		f.sqlite.close();
	});

	test('holds are counted, release once each, and a claim refuses new holds', () => {
		const holds = new ChatSessionHolds();
		const turn = holds.hold('s');
		const cycle = holds.hold('s');
		turn?.();
		turn?.();
		expect(holds.claimForPrune(['s'])).toEqual([]);
		cycle?.();
		expect(holds.claimForPrune(['s'])).toEqual(['s']);
		expect(holds.hold('s')).toBeNull();
		holds.releasePrune(['s']);
		expect(holds.hold('s')).not.toBeNull();
	});

	test('sweepRetention reports Director history in its own block', async () => {
		const f = await directorRetentionFixture();
		f.cycle('done', 'completed', old);
		const result = await sweepRetention({ commands: f.commands, db: f.db }, f.dataDir, now);
		expect(result.director).toEqual({ ...none, cycles: 1 });
		expect(result.history).toEqual({ invocations: 0, pipelineSessions: 0, runs: 0 });
		f.sqlite.close();
	});
});
