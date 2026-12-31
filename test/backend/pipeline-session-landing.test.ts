import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'bun:test';

import type { PipelineSessionRow } from '../../backend/src/services/pipeline/types.ts';
import type { SessionLanding } from '../../backend/src/types.ts';
import type { SessionOutcome } from '../../shared/src/pipeline/sessionOutcomeLabels.ts';

import { landSessionWork } from '../../backend/src/services/pipeline/sessionLanding.ts';
import { sessionLook } from '../../backend/src/services/pipeline/sessionLook.ts';
import { readLandings } from '../../shared/src/runs/held-runs.ts';
import { commitFile, git } from '../cli/_helpers/held-run-fixture.ts';
import { aidd, put } from '../cli/_helpers/publishing-fixture.ts';
import {
	type HeldPipeline,
	heldSession,
	pinOf,
	withHeldPipeline,
} from './_helpers/held-pipeline.ts';

// "Land it" on a session's page, over real holds and the real `aidd land`.

const RECORD = 'features/one/feature.json';
const json = (value: unknown): string => `${JSON.stringify(value, null, '\t')}\n`;
const ROADMAP = {
	features: {
		one: { dependencies: [], milestone: 'v1.0' },
		two: { dependencies: [], milestone: 'v1.0' },
	},
	milestones: { 'v1.0': { priority: 1 } },
};

async function lookOf(h: HeldPipeline, session: PipelineSessionRow) {
	const look = await sessionLook(h.db, session);
	if (look === null) throw new Error('no look');
	return look;
}

/** Press "Land it" on what the page shows now, or on what it showed before. */
async function press(
	h: HeldPipeline,
	session: PipelineSessionRow,
	shown?: Awaited<ReturnType<typeof lookOf>>,
	outcome: Parameters<typeof landSessionWork>[0]['outcome'] = null,
): Promise<SessionLanding> {
	const { destination, head } = shown ?? (await lookOf(h, session));
	return landSessionWork({
		db: h.db,
		outcome,
		request: { destination, head },
		rootDir: resolve(import.meta.dir, '../..'),
		session,
	});
}

async function withHeld(
	body: (h: HeldPipeline, session: PipelineSessionRow) => Promise<void>,
): Promise<void> {
	await withHeldPipeline(async (h) => {
		const session = await heldSession(h);
		await put(h.projectDir, 'roadmap.json', json(ROADMAP));
		await body(h, session);
	});
}

const mainOf = (h: HeldPipeline) => git(h.projectDir, ['rev-parse', 'refs/heads/main']);

async function taskOf(h: HeldPipeline): Promise<Record<string, unknown>> {
	return JSON.parse(await readFile(aidd(h.projectDir, RECORD), 'utf8')) as Record<
		string,
		unknown
	>;
}

describe('landing from the page', () => {
	test('lands exactly what the page shows and closes the task; a second press changes nothing', async () => {
		await withHeld(async (h, session) => {
			const shown = await lookOf(h, session);
			const done = { detail: '', landed: true, refusal: null, taskOpen: false };
			expect(await press(h, session, shown)).toEqual(done);
			expect(await mainOf(h)).toBe(shown.head);
			expect(await taskOf(h)).toMatchObject({ passes: true, status: 'completed' });
			expect(await press(h, session, shown)).toEqual(done);
			expect(await readLandings(h.projectDir)).toHaveLength(1);
			const after = await lookOf(h, session);
			expect(after).toMatchObject({ destination: null, taskOpen: false });
			expect(after.landedAt).not.toBeNull();
		});
	}, 120_000);

	test('a task that can’t be closed stays open, and trying again closes only it', async () => {
		await withHeld(async (h, session) => {
			const held = await taskOf(h);
			const owed = { acceptor: 'P', commits: ['a'], gate: 'g', owed: 'a look' };
			await put(h.projectDir, RECORD, json({ ...held, acceptanceContext: owed }));
			const landing = await press(h, session);
			expect(landing).toMatchObject({ landed: true, refusal: null, taskOpen: true });
			expect(landing.detail).toContain('one is still open');
			const after = await lookOf(h, session);
			expect(after).toMatchObject({ busy: false, taskOpen: true });
			await put(h.projectDir, RECORD, json(held));
			expect(await press(h, session)).toMatchObject({ landed: true, taskOpen: false });
			expect(await readLandings(h.projectDir)).toHaveLength(1);
		});
	}, 120_000);

	test('lands nothing with unsaved changes, a question waiting, or a copy it can’t read', async () => {
		await withHeld(async (h, session) => {
			const before = await mainOf(h);
			const pin = await pinOf(h);
			const asks: SessionOutcome = {
				kind: 'waits_for_decision',
				parkedRecords: [],
				reason: 'Which?',
			};
			expect(await press(h, session, undefined, asks)).toMatchObject({
				detail: 'Which?',
				refusal: 'question',
			});
			await writeFile(join(pin.dir, 'half.txt'), 'half');
			expect(await press(h, session)).toMatchObject({
				detail: 'half.txt',
				refusal: 'unsaved',
			});
			const shown = await lookOf(h, session);
			await rm(join(pin.dir, '.git'));
			expect((await press(h, session, shown)).refusal).toBe('failed');
			expect(await mainOf(h)).toBe(before);
		});
	}, 120_000);

	test('lands nothing while another run works, or once the project or the work has moved', async () => {
		await withHeld(async (h, session) => {
			const shown = await lookOf(h, session);
			expect(shown).toMatchObject({ behind: false, busy: false });
			await mkdir(aidd(h.projectDir, 'active-runs'), { recursive: true });
			await put(h.projectDir, 'active-runs/run_9.json', '{}');
			expect((await lookOf(h, session)).busy).toBe(true);
			expect((await press(h, session, shown)).refusal).toBe('busy');
			await rm(aidd(h.projectDir, 'active-runs/run_9.json'));
			const other = { ...shown, head: 'f'.repeat(40) };
			expect((await press(h, session, other)).refusal).toBe('work-moved');
			const tip = await commitFile(h.projectDir, 'later.txt', 'main went on\n');
			expect((await press(h, session, shown)).refusal).toBe('project-moved');
			expect((await lookOf(h, session)).behind).toBe(true);
			expect((await press(h, session)).refusal).toBe('project-moved');
			expect(await mainOf(h)).toBe(tip);
			await git(h.projectDir, ['checkout', '-q', '--detach']);
			expect((await press(h, session)).refusal).toBe('detached');
		});
	}, 120_000);
});
