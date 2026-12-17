// The check writes nothing (plan r4, r5): every file under .aidd, every git ref, the journal folder
// and the index file hash the same before and after, with no journal and with one present, and
// with an index whose stat cache is stale, which a refreshing git command would rewrite.

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { applyLanding } from '../../cli/src/orchestrator/land/land-apply.ts';
import { checkLanding } from '../../cli/src/orchestrator/land/land-check.ts';
import { journalPath } from '../../cli/src/orchestrator/land/land-journal.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { git, type HeldRunFixture, makeHeldRun } from './_helpers/held-run-fixture.ts';

async function filesUnder(dir: string): Promise<string[]> {
	if (!existsSync(dir)) return [];
	const entries = await readdir(dir, { recursive: true, withFileTypes: true });
	return entries
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name))
		.sort();
}

async function snapshot(projectDir: string, journalDir: string): Promise<string> {
	const hash = createHash('sha256');
	const files = [
		...(await filesUnder(join(projectDir, '.aidd'))),
		...(await filesUnder(journalDir)),
		join(projectDir, '.git', 'index'),
	];
	for (const file of files) hash.update(file).update(await readFile(file));
	hash.update(await git(projectDir, ['for-each-ref', '--format=%(refname) %(objectname)']));
	hash.update(await git(projectDir, ['symbolic-ref', 'HEAD']));
	return hash.digest('hex');
}

// Every tracked file's mtime moves, so the index's stat cache no longer matches the tree.
async function staleIndex(projectDir: string): Promise<void> {
	const later = new Date(Date.now() + 120_000);
	for (const name of ['file.txt', '.gitignore']) {
		await utimes(join(projectDir, name), later, later);
	}
}

async function checkWritesNothing(fixture: HeldRunFixture): Promise<string[]> {
	const { pin, projectDir } = fixture;
	const journalDir = join((await journalPath(projectDir, pin.runId)) ?? '', '..');
	await staleIndex(projectDir);
	const before = await snapshot(projectDir, journalDir);
	const report = await checkLanding(projectDir, pin);
	expect(await snapshot(projectDir, journalDir)).toBe(before);
	return report.lines;
}

describe('aidd land check is read-only', () => {
	test('with no journal', async () => {
		const fixture = await makeHeldRun();
		try {
			const lines = await checkWritesNothing(fixture);
			expect(lines.join('\n')).toContain('1 commit(s) would land');
		} finally {
			await removeTempTree(fixture.root);
		}
	});

	test('with a journal present: it reports the state and that apply will recover it', async () => {
		const fixture = await makeHeldRun();
		try {
			const { pin, projectDir } = fixture;
			const base = await git(projectDir, ['rev-parse', 'HEAD']);
			const expectRef = { ref: 'refs/heads/main', tip: base };
			const seam = (phase: string) => {
				if (phase === 'tree-updated') throw new Error('interrupted');
			};
			await expect(
				applyLanding({
					expectHead: pin.head,
					expectRef,
					projectDir,
					runId: pin.runId,
					seam,
				}),
			).rejects.toThrow('interrupted');
			const lines = (await checkWritesNothing(fixture)).join('\n');
			expect(lines).toContain('state after-read-tree; --apply will recover this.');
			expect(lines).toContain(`--expect-ref refs/heads/main=${base}`);
		} finally {
			await removeTempTree(fixture.root);
		}
	});
});
