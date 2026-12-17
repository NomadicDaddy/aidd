// What recovery may rely on: which publication a pin came from, which checkout a journal belongs to,
// and that the journal is whole before anything is written.

import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';

import type { Publishing } from './_helpers/publishing-fixture.ts';

import { findHeldPin } from '../../cli/src/orchestrator/land/land-preconditions.ts';
import { settleHold } from '../../cli/src/orchestrator/land/land-settle.ts';
import { readHeldPinFile, writeHeldPinFile } from '../../cli/src/orchestrator/run/held-pin-file.ts';
import {
	pendingPublication,
	recoverPublication,
	startPublication,
} from '../../cli/src/orchestrator/run/held-publication.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { commitFile, git } from './_helpers/held-run-fixture.ts';
import {
	aidd,
	dieAt,
	expectPublished,
	journalPath,
	land,
	NOTES,
	publishing as publishingRun,
	put,
	RECORD,
	sha256,
} from './_helpers/publishing-fixture.ts';

const roots: string[] = [];
afterAll(async () => {
	for (const root of roots) await removeTempTree(root);
});

async function publishing(runId: string): Promise<Publishing> {
	const fixture = await publishingRun(runId);
	roots.push(fixture.root);
	return fixture;
}

function change(path: string, before: string, after: string) {
	const content = Buffer.from(after).toString('base64');
	return { after: sha256(after), before: sha256(before), content, path };
}

describe('which publication wrote the pin', () => {
	test('a step that changes records at the same head is still unfinished until its pin', async () => {
		const fixture = await publishing('same-head');
		const { projectDir } = fixture;
		await fixture.publish();
		const pin = await readHeldPinFile(projectDir, 'same-head');
		await startPublication(projectDir, pin!, [change(NOTES, 'after\n', 'second step\n')]);
		expect(await pendingPublication(projectDir, 'same-head')).toBeDefined();
		expect(await recoverPublication(projectDir, 'same-head')).toBeUndefined();
		expect(await readFile(aidd(projectDir, NOTES), 'utf8')).toBe('second step\n');
	});

	test('a pin changed after it was published is not published again', async () => {
		const fixture = await publishing('changed-pin');
		const { projectDir } = fixture;
		await fixture.publish(dieAt('pin'));
		const pin = await readHeldPinFile(projectDir, 'changed-pin');
		const closedBy = { at: 'now', reason: 'gone' };
		await writeHeldPinFile(projectDir, { ...pin!, closedBy });
		expect(await recoverPublication(projectDir, 'changed-pin')).toBeUndefined();
		expect((await readHeldPinFile(projectDir, 'changed-pin'))?.closedBy).toEqual(closedBy);
	});
});

test('a linked checkout can neither recover nor land a hold published from another', async () => {
	const fixture = await publishing('linked');
	const { pin, projectDir, root } = fixture;
	const other = join(root, 'linked-checkout');
	await git(projectDir, ['worktree', 'add', '-b', 'other', other]);
	await put(other, RECORD, '{"id":"one","status":"in_progress"}\n');
	await put(other, NOTES, 'before\n');
	await put(other, 'old/gone.md', 'delete me\n');
	await fixture.publish(dieAt('journal'));
	await expect(land({ ...fixture, projectDir: other })).rejects.toThrow(
		'belongs to the checkout',
	);
	const settle = { expectHead: pin.head, keep: new Map(), projectDir: other, runId: 'linked' };
	await expect(settleHold(settle)).rejects.toThrow('belongs to the checkout');
	expect(await readFile(aidd(other, NOTES), 'utf8')).toBe('before\n');
	expect(await recoverPublication(projectDir, 'linked')).toBeUndefined();
	await expectPublished(fixture);
	await expect(findHeldPin(other, 'linked')).rejects.toThrow('belongs to the checkout');
});

describe('a journal that is not whole', () => {
	test.each([
		['missing content', { content: undefined }],
		['content that is not what it says', { content: Buffer.from('x').toString('base64') }],
	])('%s is refused before any file is written', async (_name, broken) => {
		const fixture = await publishing(`broken-${broken.content === undefined ? 'a' : 'b'}`);
		const { pin, projectDir } = fixture;
		const good = change(RECORD, '{"id":"one","status":"in_progress"}\n', '{"id":"one"}\n');
		const bad = { ...change(NOTES, 'before\n', 'after\n'), ...broken };
		const { content: _content, ...without } = bad;
		const entry = broken.content === undefined ? without : { ...bad, content: broken.content };
		await startPublication(projectDir, pin, [good, entry]);
		await expect(recoverPublication(projectDir, pin.runId)).rejects.toThrow('not a whole one');
		expect(await readFile(aidd(projectDir, RECORD), 'utf8')).toContain('in_progress');
	});
});

test('a hold whose finished journal cannot be removed is held', async () => {
	const fixture = await publishing('stuck-journal');
	const journal = journalPath(fixture);
	const result = await fixture.publish((step) => {
		if (step !== 'pin') return;
		// A folder in its place can't be removed the way a file is.
		rmSync(journal);
		mkdirSync(journal);
	});
	expect(result).toMatchObject({ applied: 2 });
	expect((await readHeldPinFile(fixture.projectDir, 'stuck-journal'))?.head).toBe(
		fixture.pin.head,
	);
});

test('an apply at an old head names the head being published when it stops', async () => {
	const fixture = await publishing('two-heads');
	const { pin, projectDir } = fixture;
	const head = await commitFile(pin.dir, 'second.txt', 'two\n');
	await startPublication(projectDir, { ...pin, head }, [change(NOTES, 'before\n', 'after\n')]);
	await put(projectDir, NOTES, 'mine\n');
	const report = await land(fixture, pin.head);
	const text = report.lines.join('\n');
	expect(report.ok).toBe(false);
	expect(text).toContain(`--head ${pin.head} is not the head being published, ${head}`);
	expect(text).toContain(`--settle --head ${head} --keep "${NOTES}=`);
	expect(text).not.toContain(`--settle --head ${pin.head}`);
});

test('settling removes the temp file a crash left beside a kept record', async () => {
	const fixture = await publishing('temp-left');
	const { pin, projectDir } = fixture;
	await fixture.publish(dieAt('journal'));
	const temp = `${aidd(projectDir, NOTES)}.aidd-tmp`;
	await writeFile(temp, 'torn');
	await put(projectDir, NOTES, 'mine\n');
	const keep = new Map([[NOTES, sha256('mine\n')]]);
	const report = await settleHold({ expectHead: pin.head, keep, projectDir, runId: pin.runId });
	expect(report.ok).toBe(true);
	expect(existsSync(temp)).toBe(false);
});

describe('a hold recovery published, once it landed', () => {
	async function landedWithoutLedger(runId: string, beforeLanding?: (dir: string) => unknown) {
		const fixture = await publishing(runId);
		await fixture.publish(dieAt('file'));
		await beforeLanding?.(fixture.pin.dir);
		expect((await land(fixture)).ok).toBe(true);
		expect(await readHeldPinFile(fixture.projectDir, runId)).toBeUndefined();
		return fixture;
	}

	test('a later land says so', async () => {
		const fixture = await landedWithoutLedger('landed-later');
		const again = await land(fixture);
		expect(again.lines[0]).toContain(`already landed at ${fixture.pin.head}`);
	});

	test('a later land finishes the cleanup that was left', async () => {
		const fixture = await landedWithoutLedger('landed-dirty', (dir) =>
			writeFile(join(dir, 'left.txt'), 'x'),
		);
		expect(existsSync(fixture.pin.dir)).toBe(true);
		await unlink(join(fixture.pin.dir, 'left.txt'));
		expect((await land(fixture)).lines.join('\n')).toContain('removed worktree');
		expect(existsSync(fixture.pin.dir)).toBe(false);
	});
});
