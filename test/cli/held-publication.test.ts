// Publishing a hold is one recoverable step: a run that dies anywhere in it leaves either the old
// state or a journal `aidd land` rolls forward, and nothing lands while records and pin disagree.

import type { Publishing, Step } from './_helpers/publishing-fixture.ts';

import { writeFileSync } from 'node:fs';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { afterAll, describe, expect, test } from 'bun:test';

import { findHeldPin } from '../../cli/src/orchestrator/land/land-preconditions.ts';
import { checkPending } from '../../cli/src/orchestrator/land/land-settle.ts';
import { comparablePath } from '../../shared/src/lib/comparablePath.ts';
import { readHeldPinFile, writeHeldPinFile } from '../../shared/src/runs/held-pin-file.ts';
import { recoverPublication, startPublication } from '../../shared/src/runs/held-publication.ts';
import { appendLanding, readLandings } from '../../shared/src/runs/held-runs.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { commitFile, git, type HeldRunFixture } from './_helpers/held-run-fixture.ts';
import {
	aidd,
	dieAt,
	expectPublished,
	journalExists,
	journalPath,
	land,
	NOTES,
	publishing as publishingRun,
	put,
	RECORD,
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

describe('publishing a hold', () => {
	test('writes the records, then the pin, and leaves no journal', async () => {
		const fixture = await publishing('whole');
		const steps: Step[] = [];
		const result = await fixture.publish((step) => steps.push(step));
		expect(result).toMatchObject({ applied: 2 });
		expect(steps).toEqual(['journal', 'file', 'file', 'file', 'pin']);
		await expectPublished(fixture);
		expect(await readHeldPinFile(fixture.projectDir, 'whole')).toMatchObject(fixture.pin);
		expect(await journalExists(fixture)).toBe(false);
	});

	test('a conflict found before the journal changes nothing', async () => {
		const fixture = await publishing('conflict');
		await put(fixture.projectDir, NOTES, 'someone else\n');
		expect(await fixture.publish()).toEqual({ conflicted: [NOTES] });
		expect(await journalExists(fixture)).toBe(false);
		expect(await readHeldPinFile(fixture.projectDir, 'conflict')).toBeUndefined();
		expect(await readFile(aidd(fixture.projectDir, RECORD), 'utf8')).toContain('in_progress');
	});

	test('an edit that lands before the first write is a conflict, and the journal goes', async () => {
		const fixture = await publishing('early');
		const path = aidd(fixture.projectDir, NOTES);
		const result = await fixture.publish((step) => {
			if (step === 'journal') writeFileSync(path, 'someone else\n');
		});
		expect(result).toEqual({ conflicted: [NOTES] });
		expect(await journalExists(fixture)).toBe(false);
		expect(await readFile(path, 'utf8')).toBe('someone else\n');
		expect(await readFile(aidd(fixture.projectDir, RECORD), 'utf8')).toContain('in_progress');
	});
});

describe('an edit between two of its writes', () => {
	test('stops it there, keeps the edit, and leaves a journal to settle', async () => {
		const fixture = await publishing('between');
		const { pin, projectDir } = fixture;
		const result = await fixture.publish((step) => {
			if (step === 'file') writeFileSync(aidd(projectDir, NOTES), 'someone else\n');
		});
		expect(result).toEqual({ pending: `${NOTES} changed while it was written` });
		expect(await readFile(aidd(projectDir, NOTES), 'utf8')).toBe('someone else\n');
		expect(await readFile(aidd(projectDir, RECORD), 'utf8')).toContain('blocked');
		expect(await readHeldPinFile(projectDir, pin.runId)).toBeUndefined();
		const report = await checkPending(projectDir, pin.runId);
		expect(report?.lines.join('\n')).toContain(`--keep "${NOTES}=`);
	});
});

describe('a publication cut short', () => {
	test.each([
		['the journal was written', 'journal', 1],
		['one file was written', 'file', 1],
		['every file was written', 'file', 3],
		['the pin was written', 'pin', 1],
	] as const)('after %s: land finishes it, then lands', async (_name, step, nth) => {
		const fixture = await publishing(`cut-${step}-${nth}`);
		const result = await fixture.publish(dieAt(step, nth));
		expect(result).toEqual({ pending: `died at ${step} ${nth}` });
		expect(await journalExists(fixture)).toBe(true);
		const report = await land(fixture);
		expect(report.lines.join('\n')).toContain('landed');
		expect(report.ok).toBe(true);
		await expectPublished(fixture);
		expect(await journalExists(fixture)).toBe(false);
		expect(await git(fixture.projectDir, ['rev-parse', 'main'])).toBe(fixture.pin.head);
	});

	test('the check says so, names the settle command, and writes nothing', async () => {
		const fixture = await publishing('check');
		await fixture.publish(dieAt('file'));
		const { pin, projectDir } = fixture;
		const journal = journalPath(fixture);
		const before = await readFile(journal, 'utf8');
		const report = await checkPending(projectDir, 'check');
		expect(report?.ok).toBe(false);
		expect(report?.lines.join('\n')).toContain(`--settle --head ${pin.head}`);
		expect(report?.lines.join('\n')).toContain(`--apply --head ${pin.head} --expect-ref`);
		expect(await readFile(journal, 'utf8')).toBe(before);
		expect(await readFile(aidd(projectDir, NOTES), 'utf8')).toBe('before\n');
		expect(await readHeldPinFile(projectDir, 'check')).toBeUndefined();
	});

	test('once the pin is written, later edits are not conflicts', async () => {
		const fixture = await publishing('later');
		await fixture.publish(dieAt('pin'));
		await put(fixture.projectDir, NOTES, 'edited after publishing\n');
		expect(await checkPending(fixture.projectDir, 'later')).toBeUndefined();
		expect(await recoverPublication(fixture.projectDir, 'later')).toBeUndefined();
		expect(await journalExists(fixture)).toBe(false);
		expect(await readFile(aidd(fixture.projectDir, NOTES), 'utf8')).toBe(
			'edited after publishing\n',
		);
	});

	test('a head moved by the recovery itself is refused', async () => {
		const fixture = await publishing('moved');
		const { pin, projectDir } = fixture;
		await writeHeldPinFile(projectDir, pin);
		const head = await commitFile(pin.dir, 'second.txt', 'two\n');
		await startPublication(projectDir, { ...pin, head }, []);
		const report = await land(fixture);
		expect(report.ok).toBe(false);
		expect(report.lines[0]).toBe(`--head ${pin.head} is not the held head ${head}`);
		expect((await readHeldPinFile(projectDir, 'moved'))?.head).toBe(head);
		expect(await readLandings(projectDir)).toEqual([]);
	});

	test('a torn journal is refused, never read as absent', async () => {
		const fixture = await publishing('torn');
		await fixture.publish(dieAt('file'));
		const journal = journalPath(fixture);
		await writeFile(journal, '{"files":[]}');
		await expect(land(fixture)).rejects.toThrow('does not name its checkout');
		const project = comparablePath(fixture.projectDir);
		await writeFile(journal, JSON.stringify({ files: [], project }));
		await expect(land(fixture)).rejects.toThrow('is not a whole one for torn');
		expect(await readLandings(fixture.projectDir)).toEqual([]);
	});
});

describe('which pin wins', () => {
	async function ledgerLine({ pin, projectDir }: HeldRunFixture, head: string): Promise<void> {
		const line = { runId: pin.runId, worktree: { ...pin, head, mergeStatus: 'held' } };
		await appendFile(aidd(projectDir, 'runs.jsonl'), `${JSON.stringify(line)}\n`);
	}

	test('the pin file, over a newer ledger line', async () => {
		const fixture = await publishing('file-wins');
		await writeHeldPinFile(fixture.projectDir, fixture.pin);
		await ledgerLine(fixture, 'f'.repeat(40));
		expect(await findHeldPin(fixture.projectDir, 'file-wins')).toEqual(fixture.pin);
	});

	test('a landed hold is landed at its landed head, whatever an older ledger line says', async () => {
		const fixture = await publishing('landed');
		const { pin, projectDir } = fixture;
		await ledgerLine(fixture, pin.base);
		await git(projectDir, ['merge', '--ff-only', pin.head]);
		const at = new Date().toISOString();
		const ref = 'refs/heads/main';
		await appendLanding(projectDir, {
			at,
			head: pin.head,
			previousTip: pin.base,
			ref,
			runId: pin.runId,
		});
		expect((await findHeldPin(projectDir, 'landed'))?.head).toBe(pin.head);
		const old = await land(fixture, pin.base);
		expect(old.ok).toBe(false);
		expect(old.lines[0]).toContain('is not the held head');
		const again = await land(fixture);
		expect(again.lines[0]).toContain(`already landed at ${pin.head}`);
		expect(await readLandings(projectDir)).toHaveLength(1);
	});
});
