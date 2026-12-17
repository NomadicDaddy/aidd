import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import { pipelineSessions, runs } from '../../backend/src/db/schema.ts';
import { closeEndedSessionHolds } from '../../backend/src/services/run/sessionHoldClose.ts';
import { sessionPin } from '../../shared/src/runs/held-session.ts';
import { aidd, dieAt, publishing, RECORD } from '../cli/_helpers/publishing-fixture.ts';

// When an ended session's hold may be closed (worktree-hold-launch-and-recipe-steps criterion 3).

const SESSION = 'pipe';

// An ended session whose hold is still open to it, left by a step that died at its journal.
async function ended(sessionStatus = 'failed') {
	const { pin, projectDir, publish } = await publishing('first');
	pin.session = SESSION;
	await publish(dieAt('journal'));
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	const { db } = wrapWebDatabase(sqlite);
	await db.insert(pipelineSessions).values({
		hold: 'closing',
		id: SESSION,
		parametersJson: '{}',
		projectName: 'p',
		projectPath: projectDir,
		recipeId: 'r',
		recipeName: 'R',
		startedAt: 1,
		status: sessionStatus,
		totalSteps: 1,
	});
	const cancelled: string[] = [];
	const sweep = async () => {
		const cancelRun = async (id: string) => {
			cancelled.push(id);
			await db.update(runs).set({ status: 'stopped' });
		};
		await closeEndedSessionHolds({ cancelRun, db });
		return (await db.select().from(pipelineSessions))[0]?.hold;
	};
	const addRun = (status: string) =>
		db.insert(runs).values({
			backend: 'native',
			id: 'run',
			mode: 'coding',
			pipelineSessionId: SESSION,
			projectName: 'p',
			projectPath: projectDir,
			startedAt: 1,
			status,
		});
	const isOpen = async () => (await sessionPin(projectDir, SESSION)) !== undefined;
	return { addRun, cancelled, db, isOpen, projectDir, sqlite, sweep };
}

describe('closing the hold of an ended session', () => {
	test('waits for a run that is still working', async () => {
		const { addRun, db, isOpen, sqlite, sweep } = await ended();
		await addRun('running');
		expect(await sweep()).toBe('closing');
		expect(await isOpen()).toBe(true);
		await db.update(runs).set({ status: 'completed' });
		expect(await sweep()).toBe('closed');
		expect(await isOpen()).toBe(false);
		sqlite.close();
	}, 30_000);

	test('cancels a run that never started', async () => {
		const { addRun, cancelled, sqlite, sweep } = await ended();
		await addRun('queued');
		expect(await sweep()).toBe('closed');
		expect(cancelled).toEqual(['run']);
		sqlite.close();
	}, 30_000);

	test('stays closing until a person settles a publication that stopped', async () => {
		const { isOpen, projectDir, sqlite, sweep } = await ended();
		await writeFile(aidd(projectDir, RECORD), 'changed by someone\n');
		expect(await sweep()).toBe('closing');
		expect(await isOpen()).toBe(true);
		sqlite.close();
	}, 30_000);

	test('leaves a session that is still going alone', async () => {
		const { isOpen, sqlite, sweep } = await ended('running');
		expect(await sweep()).toBe('closing');
		expect(await isOpen()).toBe(true);
		sqlite.close();
	}, 30_000);
});
