import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';

import { withMetadataWriteClaim } from '../../shared/src/metadata/metadata-write-claim.ts';
import {
	readRecord,
	record,
	recordPath,
	sessionProject,
	startStep,
	type Step,
} from './_helpers/held-session-fixture.ts';
import { aidd, put } from './_helpers/publishing-fixture.ts';

// A run with no commits leaves nothing to hold and writes its records back. That write and any other
// writer's go one at a time (worktree-hold-launch-and-recipe-steps, roadmap-writers-join-milestone-guard).

// A run that completed record `two` without a commit.
async function finishing(): Promise<{ projectDir: string; step: Step }> {
	const projectDir = await sessionProject();
	const step = await startStep(projectDir, 'run1', { mode: 'directive' });
	await put(step.worktree.dir, recordPath('two'), record('two', 'completed'));
	return { projectDir, step };
}

// Read record `two` and write it back with a person's note, as a panel edit does.
function edit(projectDir: string, between: () => Promise<void> = async () => undefined) {
	const path = aidd(projectDir, recordPath('two'));
	return withMetadataWriteClaim(projectDir, async () => {
		const read = JSON.parse(await readFile(path, 'utf8')) as object;
		await between();
		await writeFile(path, `${JSON.stringify({ ...read, note: 'mine' }, null, '\t')}\n`);
	});
}

describe("writing a finished run's records back", () => {
	test('waits for an edit already under way, then keeps it and the worktree', async () => {
		const { projectDir, step } = await finishing();
		let finished: Promise<{ mergeStatus?: string; metadataConflict?: string[] }> | undefined;
		await edit(projectDir, async () => {
			finished = step.finish();
			// Long enough for a write-back that didn't wait to have written.
			await Bun.sleep(1500);
			expect((await readRecord(projectDir, 'two'))['status']).toBe('in_progress');
		});
		const result = await finished;
		expect(JSON.stringify(result)).toContain(recordPath('two'));
		expect(await readRecord(projectDir, 'two')).toMatchObject({
			note: 'mine',
			status: 'in_progress',
		});
		expect(existsSync(step.worktree.dir)).toBe(true);
	}, 60_000);

	test('is read by an edit that comes after it', async () => {
		const { projectDir, step } = await finishing();
		expect((await step.finish()).mergeStatus).toBe('noop');
		await edit(projectDir);
		expect(await readRecord(projectDir, 'two')).toMatchObject({
			note: 'mine',
			status: 'completed',
		});
	}, 60_000);

	test('keeps the worktree when another writer never lets go', async () => {
		const { projectDir, step } = await finishing();
		const { promise, resolve } = Promise.withResolvers<void>();
		const writer = edit(projectDir, () => promise);
		const result = await step.finish();
		resolve();
		await writer;
		expect(JSON.stringify(result)).toContain(recordPath('two'));
		expect((await readRecord(projectDir, 'two'))['status']).toBe('in_progress');
		expect(existsSync(step.worktree.dir)).toBe(true);
	}, 60_000);
});
