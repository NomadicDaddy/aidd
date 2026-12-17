// A held branch whose run has `.aidd` changes ready to publish, and a way to cut that short.

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect } from 'bun:test';

import { applyLanding } from '../../../cli/src/orchestrator/land/land-apply.ts';
import {
	pendingPublication,
	type PublicationSeam,
} from '../../../cli/src/orchestrator/run/held-publication.ts';
import { publishHeldRun } from '../../../cli/src/orchestrator/run/held-publish.ts';
import { seedWorktreeMetadata } from '../../../cli/src/orchestrator/run/worktree-metadata-session.ts';
import { git, type HeldRunFixture, makeHeldRun } from './held-run-fixture.ts';

export const RECORD = 'features/one/feature.json';
export const NOTES = 'notes.md';
export const GONE = 'old/gone.md';

export type Step = Parameters<PublicationSeam>[0];

export interface Publishing extends HeldRunFixture {
	publish: (seam?: PublicationSeam) => ReturnType<typeof publishHeldRun>;
}

export function aidd(dir: string, path: string): string {
	return join(dir, '.aidd', path);
}

export async function put(dir: string, path: string, text: string): Promise<void> {
	await mkdir(dirname(aidd(dir, path)), { recursive: true });
	await writeFile(aidd(dir, path), text);
}

export function sha256(text: string): string {
	return createHash('sha256').update(text).digest('hex');
}

/** A held branch whose run completed a record, changed a file and deleted another, unpublished. */
export async function publishing(runId: string): Promise<Publishing> {
	const fixture = await makeHeldRun(runId);
	const { pin, projectDir } = fixture;
	await rm(aidd(projectDir, 'runs.jsonl'));
	await put(projectDir, RECORD, '{"id":"one","status":"in_progress"}\n');
	await put(projectDir, NOTES, 'before\n');
	await put(projectDir, GONE, 'delete me\n');
	const session = await seedWorktreeMetadata(projectDir, pin.dir);
	await put(pin.dir, RECORD, '{"id":"one","status":"completed","passes":true}\n');
	await put(pin.dir, NOTES, 'after\n');
	await rm(aidd(pin.dir, GONE));
	return {
		...fixture,
		publish: (seam) => publishHeldRun({ pin, projectDir, seam, session, worktreeDir: pin.dir }),
	};
}

/** Throws at the nth `step`, as a process that died there would leave things. */
export function dieAt(step: Step, nth = 1): PublicationSeam {
	let seen = 0;
	return (at) => {
		if (at === step && ++seen === nth) throw new Error(`died at ${step} ${nth}`);
	};
}

export async function land(fixture: HeldRunFixture, head = fixture.pin.head) {
	const { pin, projectDir } = fixture;
	const tip = await git(projectDir, ['rev-parse', 'refs/heads/main']);
	const expectRef = { ref: 'refs/heads/main', tip };
	return applyLanding({ expectHead: head, expectRef, projectDir, runId: pin.runId });
}

export async function expectPublished({ pin, projectDir }: HeldRunFixture): Promise<void> {
	const record = JSON.parse(await readFile(aidd(projectDir, RECORD), 'utf8')) as object;
	expect(record).toMatchObject({
		blockingContext: { held: { head: pin.head, runId: pin.runId } },
		passes: false,
		status: 'waiting_approval',
	});
	expect(await readFile(aidd(projectDir, NOTES), 'utf8')).toBe('after\n');
	expect(existsSync(aidd(projectDir, GONE))).toBe(false);
	expect(existsSync(dirname(aidd(projectDir, GONE)))).toBe(false);
	expect(await pendingPublication(projectDir, pin.runId)).toBeUndefined();
}

export function journalPath({ pin, projectDir }: HeldRunFixture): string {
	return join(projectDir, '.git', 'aidd', 'publish', `${pin.runId}.json`);
}

export async function journalExists(fixture: HeldRunFixture): Promise<boolean> {
	return existsSync(journalPath(fixture));
}
