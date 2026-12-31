import type { SavedLook } from '../../shared/src/runs/look-list-file.ts';

import { eq } from 'drizzle-orm';
import { readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import type { PipelineSessionRow } from '../../backend/src/services/pipeline/types.ts';

import { pipelineSessions } from '../../backend/src/db/schema.ts';
import { sessionEvidence, sessionLook } from '../../backend/src/services/pipeline/sessionLook.ts';
import { gitOutput } from '../../shared/src/lib/gitOutput.ts';
import { landCommand } from '../../shared/src/runs/land-command.ts';
import { lookListPath, writeLook } from '../../shared/src/runs/look-list-file.ts';
import { parseLookList } from '../../shared/src/runs/look-list.ts';
import { land, put } from '../cli/_helpers/publishing-fixture.ts';
import {
	coding,
	ended,
	type HeldPipeline,
	holdWork,
	landFixture,
	launched,
	pinOf,
	withHeldPipeline,
} from './_helpers/held-pipeline.ts';

// What the page of a session's held work is given, over real holds.

const PICTURE = '.aidd/reports/evidence/one/phone.png';
const LOG = '.aidd/reports/evidence/one/tests.log';
const TOKEN = `ghp_${'a1B2'.repeat(9)}`;

const LIST = {
	built: ['Copying'],
	criteria: [{ number: 1, pictures: [PICTURE], record: 'one', result: 'met', title: 'Copies' }],
	findings: [],
	tests: [{ log: LOG, name: 'All tests', result: '3 passed' }],
	verdict: 'It works.',
};

async function rowOf(h: HeldPipeline, id: string): Promise<PipelineSessionRow> {
	const [row] = await h.db.select().from(pipelineSessions).where(eq(pipelineSessions.id, id));
	if (row === undefined) throw new Error(`no session ${id}`);
	return row;
}

async function heldSession(h: HeldPipeline): Promise<PipelineSessionRow> {
	const session = await h.launch({ id: 'x', name: 'X', steps: [coding('first')] }, true);
	await launched(h, 1);
	await holdWork(h, 1, { file: 'first.txt', record: 'one' });
	await ended(h, session.id, 'completed');
	return rowOf(h, session.id);
}

async function saveList(h: HeldPipeline, list: unknown = LIST): Promise<void> {
	const { base, head, runId } = await pinOf(h);
	await put(h.projectDir, 'reports/evidence/one/phone.png', 'png');
	await put(h.projectDir, 'reports/evidence/one/tests.log', `token ${TOKEN}\n3 passed\n`);
	await writeLook(h.projectDir, {
		aiCoAuthors: [],
		base,
		head,
		heldRun: runId,
		list: list as object & SavedLook['list'],
		madeAt: '2026-12-31T12:00:00.000Z',
		madeBy: 'run_1',
		recordChanges: [],
	});
}

describe('the page of a session', () => {
	test('has the list, the task, the command and what was left uncommitted', async () => {
		await withHeldPipeline(async (h) => {
			const row = await heldSession(h);
			await saveList(h);
			const pin = await pinOf(h);
			await writeFile(join(pin.dir, 'half.txt'), 'half');
			const read = parseLookList(LIST);
			expect(await sessionLook(h.db, row)).toEqual({
				aiCoAuthors: [],
				branch: pin.branch,
				command: landCommand(row.projectPath, 'run_1'),
				dir: pin.dir,
				head: pin.head,
				landedAt: null,
				list: read.kind === 'list' ? read.list : null,
				madeAt: '2026-12-31T12:00:00.000Z',
				problems: [],
				recordChanges: [],
				records: [{ description: '', id: 'one', title: 'one' }],
				unsaved: ['half.txt'],
			});
		});
	}, 60_000);

	test('says that there is no list, or why it can’t be shown', async () => {
		await withHeldPipeline(async (h) => {
			const row = await heldSession(h);
			const without = await sessionLook(h.db, row);
			expect(without).toMatchObject({ aiCoAuthors: [], list: null, madeAt: null });
			expect(without?.records).toHaveLength(1);
			await saveList(h, { ...LIST, verdict: undefined });
			const faulty = await sessionLook(h.db, row);
			expect(faulty?.list).toBeNull();
			expect(faulty?.problems.join()).toContain('verdict');
		});
	}, 60_000);

	// The build of 2026-12-31, noon, kept the changes inside the list and none beside it.
	test('opens a file saved before aidd compared the records itself', async () => {
		await withHeldPipeline(async (h) => {
			const row = await heldSession(h);
			await saveList(h);
			const { recordChanges, ...saved } = JSON.parse(
				await readFile(lookListPath(h.projectDir, await pinOf(h)), 'utf8'),
			) as SavedLook;
			const older = { ...saved, list: { ...saved.list, recordChanges } };
			await writeFile(lookListPath(h.projectDir, await pinOf(h)), JSON.stringify(older));
			const look = await sessionLook(h.db, row);
			expect(look).toMatchObject({ list: null, recordChanges: [] });
			expect(look?.problems.join()).toContain('recordChanges');
		});
	}, 60_000);

	test('leaves the index of the held copy alone', async () => {
		await withHeldPipeline(async (h) => {
			const row = await heldSession(h);
			const { dir } = await pinOf(h);
			// A file whose time moved is what makes a plain status write the index anew.
			await utimes(join(dir, 'first.txt'), new Date(), new Date(Date.now() - 86_400_000));
			const index = (await gitOutput(dir, ['rev-parse', '--absolute-git-dir']))?.trim() ?? '';
			const before = await readFile(join(index, 'index'));
			expect((await sessionLook(h.db, row))?.unsaved).toEqual([]);
			expect((await readFile(join(index, 'index'))).equals(before)).toBe(true);
			// The control: without the option, the same read does write it.
			await gitOutput(dir, ['status', '--porcelain=v1']);
			expect((await readFile(join(index, 'index'))).equals(before)).toBe(false);
		});
	}, 60_000);

	test('stays once the work has landed, without the command', async () => {
		await withHeldPipeline(async (h) => {
			const row = await heldSession(h);
			await saveList(h);
			const pin = await pinOf(h);
			expect((await land(landFixture(h, pin), pin.head)).ok).toBe(true);
			const look = await sessionLook(h.db, row);
			expect(look).toMatchObject({ command: null, head: pin.head, unsaved: [] });
			expect(look?.landedAt).toBeString();
			expect(look?.list?.verdict).toBe('It works.');
			expect(look?.records.map(({ id }) => id)).toEqual(['one']);
		});
	}, 60_000);

	test('is nothing while the session goes on, or when it held nothing', async () => {
		await withHeldPipeline(async (h) => {
			const row = await heldSession(h);
			expect(await sessionLook(h.db, { ...row, status: 'running' })).toBeNull();
			expect(await sessionLook(h.db, { ...row, hold: null })).toBeNull();
			expect(await sessionLook(h.db, { ...row, id: 'other' })).toBeNull();
		});
	}, 60_000);
});

describe('a file of the list', () => {
	test('is served as a picture or as text, with secrets hidden', async () => {
		await withHeldPipeline(async (h) => {
			const row = await heldSession(h);
			await saveList(h);
			const png = Buffer.from('png').toString('base64');
			expect(await sessionEvidence(h.db, row, PICTURE)).toEqual({
				content: `data:image/png;base64,${png}`,
				kind: 'picture',
				truncated: false,
			});
			const log = await sessionEvidence(h.db, row, LOG);
			expect(log).toMatchObject({ kind: 'text', truncated: false });
			expect(log.content).toContain('3 passed');
			expect(log.content).not.toContain(TOKEN);
		});
	}, 60_000);

	test('is refused when the list doesn’t name it, or it is gone', async () => {
		await withHeldPipeline(async (h) => {
			const row = await heldSession(h);
			const gone = '.aidd/reports/evidence/one/gone.log';
			await put(h.projectDir, 'reports/evidence/one/other.log', 'x');
			await saveList(h, { ...LIST, tests: [{ log: gone, name: 'T', result: 'ok' }] });
			const refused = async (path: string) =>
				sessionEvidence(h.db, row, path).then(
					() => 'served',
					(err: { status?: number } & Error) => err.status,
				);
			expect(await refused('.aidd/reports/evidence/one/other.log')).toBe(404);
			expect(await refused('.aidd/project.json')).toBe(404);
			expect(await refused(gone)).toBe(404);
			expect(await refused(PICTURE)).toBeString();
		});
	}, 60_000);
});
