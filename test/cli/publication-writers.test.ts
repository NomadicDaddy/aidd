// Publishing a hold beside other users of the same records: a writer that takes the claim, as a panel
// edit does, and a reader that has a file open.

import { existsSync } from 'node:fs';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';

import type { Publishing } from './_helpers/publishing-fixture.ts';

import { writeWhole } from '../../cli/src/orchestrator/run/held-pin-file.ts';
import { withMetadataWriteClaim } from '../../shared/src/metadata/metadata-write-claim.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { aidd, NOTES, publishing as publishingRun, RECORD } from './_helpers/publishing-fixture.ts';

const roots: string[] = [];
afterAll(async () => {
	for (const root of roots) await removeTempTree(root);
});

async function publishing(runId: string): Promise<Publishing> {
	const fixture = await publishingRun(runId);
	roots.push(fixture.root);
	return fixture;
}

describe('another writer at the records', () => {
	/** A writer that takes the claim, like a panel edit: it reads, waits for `gate`, then writes. */
	function edit(projectDir: string, gate: Promise<unknown>, started: () => void) {
		return withMetadataWriteClaim(projectDir, async () => {
			const text = await readFile(aidd(projectDir, NOTES), 'utf8');
			started();
			await gate;
			await writeFile(aidd(projectDir, NOTES), `${text}edited\n`);
		});
	}

	test('one that got there first is waited for, and its edit is a conflict', async () => {
		const fixture = await publishing('edit-first');
		const { projectDir } = fixture;
		const started = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		const editing = edit(projectDir, gate.promise, started.resolve);
		await started.promise;
		const published = fixture.publish((step) => {
			if (step === 'journal') setTimeout(gate.resolve, 100);
		});
		expect(await published).toEqual({ conflicted: [NOTES] });
		await editing;
		expect(await readFile(aidd(projectDir, NOTES), 'utf8')).toBe('before\nedited\n');
		expect(await readFile(aidd(projectDir, RECORD), 'utf8')).toContain('in_progress');
	});

	test('one that comes after the first file waits, then edits what was published', async () => {
		const fixture = await publishing('edit-later');
		const { projectDir } = fixture;
		let editing: Promise<void> | undefined;
		const result = await fixture.publish((step) => {
			if (step === 'file') editing ??= edit(projectDir, Promise.resolve(), () => undefined);
		});
		expect(result).toMatchObject({ applied: 2 });
		expect(editing).toBeDefined();
		await editing;
		expect(await readFile(aidd(projectDir, NOTES), 'utf8')).toBe('after\nedited\n');
	});

	test('one that never finishes ends the wait with an error, and nothing is written', async () => {
		const fixture = await publishing('edit-stuck');
		const started = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		const editing = edit(fixture.projectDir, gate.promise, started.resolve);
		await started.promise;
		const second = withMetadataWriteClaim(fixture.projectDir, async () => 'wrote', 200);
		await expect(second).rejects.toThrow('another writer is changing');
		gate.resolve();
		await editing;
	});
});

test('a reader that has the file open for a moment does not stop the write', async () => {
	const fixture = await publishing('reader');
	const path = aidd(fixture.projectDir, NOTES);
	const reader = await open(path, 'r');
	const closing = Bun.sleep(150).then(() => reader.close());
	await writeWhole(path, 'new\n');
	await closing;
	expect(await readFile(path, 'utf8')).toBe('new\n');
	expect(existsSync(`${path}.aidd-tmp`)).toBe(false);
});

test('a write that can never land leaves no temp file', async () => {
	const fixture = await publishing('blocked');
	const path = join(fixture.projectDir, '.aidd', 'folder');
	await mkdir(join(path, 'inside'), { recursive: true });
	await expect(writeWhole(path, 'x')).rejects.toThrow();
	expect(existsSync(`${path}.aidd-tmp`)).toBe(false);
});
