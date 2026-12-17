// A publication that stopped because someone else changed one of its files: nothing is written over
// it, and `aidd land --settle` keeps exactly the state a person was shown.

import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';

import type { HeldRunFixture } from './_helpers/held-run-fixture.ts';
import type { Publishing } from './_helpers/publishing-fixture.ts';

import { settleHold } from '../../cli/src/orchestrator/land/land-settle.ts';
import { readHeldPinFile } from '../../cli/src/orchestrator/run/held-pin-file.ts';
import { readLandings } from '../../shared/src/runs/held-runs.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import {
	aidd,
	dieAt,
	GONE,
	journalExists,
	land,
	NOTES,
	publishing as publishingRun,
	put,
	RECORD,
	sha256,
} from './_helpers/publishing-fixture.ts';

const CHANGED = [RECORD, NOTES, GONE].sort();

const roots: string[] = [];
afterAll(async () => {
	for (const root of roots) await removeTempTree(root);
});

async function publishing(runId: string): Promise<Publishing> {
	const fixture = await publishingRun(runId);
	roots.push(fixture.root);
	return fixture;
}

describe('a file someone else changed mid-publication', () => {
	/** Cut short once the journal is written; then someone else writes `path`. */
	async function stoppedOn(runId: string, path: string, text: string): Promise<Publishing> {
		const fixture = await publishing(runId);
		await fixture.publish(dieAt('journal'));
		await put(fixture.projectDir, path, text);
		return fixture;
	}

	function settle(fixture: HeldRunFixture, keep: [string, string][], head = fixture.pin.head) {
		const { pin, projectDir } = fixture;
		return settleHold({
			expectHead: head,
			keep: new Map(keep),
			projectDir,
			runId: pin.runId,
		});
	}

	test.each(CHANGED)('%s stops the recovery, and nothing is written', async (path) => {
		const fixture = await stoppedOn(`stop-${CHANGED.indexOf(path)}`, path, 'mine\n');
		const report = await land(fixture);
		expect(report.ok).toBe(false);
		expect(report.lines.join('\n')).toContain(`--keep "${path}=${sha256('mine\n')}"`);
		const others = CHANGED.filter((other) => other !== path && other !== GONE);
		for (const other of others) {
			const text = await readFile(aidd(fixture.projectDir, other), 'utf8');
			expect(text).toBe(
				other === NOTES ? 'before\n' : '{"id":"one","status":"in_progress"}\n',
			);
		}
		expect(await readHeldPinFile(fixture.projectDir, fixture.pin.runId)).toBeUndefined();
		expect(await readLandings(fixture.projectDir)).toEqual([]);
	});

	test('settling keeps it, finishes the rest, and the landing records it', async () => {
		const fixture = await stoppedOn('settle', NOTES, 'mine\n');
		const report = await settle(fixture, [[NOTES, sha256('mine\n')]]);
		expect(report.ok).toBe(true);
		expect(await readFile(aidd(fixture.projectDir, NOTES), 'utf8')).toBe('mine\n');
		expect(existsSync(aidd(fixture.projectDir, GONE))).toBe(false);
		expect(await journalExists(fixture)).toBe(false);
		const kept = [expect.objectContaining({ path: NOTES, sha256: sha256('mine\n') })];
		expect((await readHeldPinFile(fixture.projectDir, 'settle'))?.settled).toEqual(kept);
		expect((await land(fixture)).ok).toBe(true);
		expect((await readLandings(fixture.projectDir))[0]?.pin?.settled).toEqual(kept);
	});

	test('settling a file that was deleted keeps it deleted', async () => {
		const fixture = await stoppedOn('absent', NOTES, 'x');
		await rm(aidd(fixture.projectDir, NOTES));
		expect((await settle(fixture, [[NOTES, 'absent']])).ok).toBe(true);
		expect(existsSync(aidd(fixture.projectDir, NOTES))).toBe(false);
	});

	test('settling refuses anything but exactly what was checked, and changes nothing', async () => {
		const fixture = await stoppedOn('exact', NOTES, 'mine\n');
		const mine: [string, string] = [NOTES, sha256('mine\n')];
		const journal = join(fixture.projectDir, '.git', 'aidd', 'publish', 'exact.json');
		const before = await readFile(journal, 'utf8');
		const refusals = [
			[await settle(fixture, []), 'no --keep names it'],
			[await settle(fixture, [mine, [RECORD, sha256('x')]]), 'did not stop the publication'],
			[await settle(fixture, [mine], 'f'.repeat(40)), 'is not the head being published'],
		] as const;
		await put(fixture.projectDir, NOTES, 'mine again\n');
		const changed = await settle(fixture, [mine]);
		for (const [report, reason] of [...refusals, [changed, 'not the checked'] as const]) {
			expect(report.ok).toBe(false);
			expect(report.lines[0]).toContain(reason);
		}
		expect(await readFile(journal, 'utf8')).toBe(before);
		expect(await readFile(aidd(fixture.projectDir, RECORD), 'utf8')).toContain('in_progress');
		expect(await readHeldPinFile(fixture.projectDir, 'exact')).toBeUndefined();
	});

	test('settling refuses when nothing is pending', async () => {
		const fixture = await publishing('settled-already');
		await fixture.publish();
		const report = await settle(fixture, []);
		expect(report.ok).toBe(false);
		expect(report.lines[0]).toContain('no publication to finish');
	});
});
