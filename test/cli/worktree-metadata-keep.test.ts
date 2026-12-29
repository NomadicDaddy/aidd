import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import { finalizeRunWorktree } from '../../cli/src/orchestrator/run/worktree-evidence.ts';
import { keptMetadataDir } from '../../cli/src/orchestrator/run/worktree-metadata-keep.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import {
	canonicalStore,
	discardedRun,
	discardedRunRoots,
	featurePath,
} from './_helpers/discarded-run-fixture.ts';
import { git } from './_helpers/run-close-fixture.ts';

// A run that ends on an exit keepsRunWork rejects never merges, so its .aidd edits never reach the
// canonical store. They are copied beside its evidence before teardown, whatever teardown then
// does, and the canonical store is left exactly as it was (keep.md run 13, exit 7).

afterAll(async () => {
	for (const root of discardedRunRoots) await removeTempTree(root);
});

const blocked = orchestratorExitCodes.validationError;

async function keptFiles(dir: string): Promise<string[]> {
	if (!existsSync(dir)) return [];
	const entries = await readdir(dir, { recursive: true, withFileTypes: true });
	return entries
		.filter((entry) => entry.isFile())
		.map((entry) =>
			join(entry.parentPath, entry.name)
				.slice(dir.length + 1)
				.replaceAll('\\', '/'),
		)
		.sort();
}

function finalize(run: Awaited<ReturnType<typeof discardedRun>>, exitCode: number = blocked) {
	return finalizeRunWorktree({
		exitCode,
		projectDir: run.canonical.projectDir,
		session: run.session,
		worktree: run.worktree,
	});
}

describe('a run that ends without merging keeps its .aidd edits', () => {
	test('copies each changed file and lists each deleted one before removing the worktree', async () => {
		const run = await discardedRun('removed');
		const changedRecord = await readFile(join(run.worktree.dir, '.aidd', featurePath), 'utf8');
		const before = await canonicalStore(run.canonical.projectDir);

		const finalization = await finalize(run);

		const dir = keptMetadataDir(run.canonical.projectDir, 'run1');
		expect(dir.replaceAll('\\', '/')).toEndWith('.aidd/reports/evidence/runs/run1/metadata');
		expect(finalization.mergeStatus).toBe('discarded');
		expect(finalization.teardown?.kind).toBe('removed');
		expect(existsSync(run.worktree.dir)).toBe(false);
		expect(finalization.keptMetadata).toEqual({ changed: 2, deleted: 1, dir });
		expect(await keptFiles(dir)).toEqual([
			'deleted.txt',
			'files/CHANGELOG.md',
			`files/${featurePath}`,
		]);
		expect(await readFile(join(dir, 'files', featurePath), 'utf8')).toBe(changedRecord);
		expect(await readFile(join(dir, 'deleted.txt'), 'utf8')).toBe('old-notes.md\n');
		expect(await canonicalStore(run.canonical.projectDir)).toEqual(before);
	});

	test('writes the deleted list when the run only deleted files', async () => {
		const run = await discardedRun('deletions-only', false);
		await rm(join(run.worktree.dir, '.aidd', 'screen-map.md'));

		const finalization = await finalize(run);

		const dir = keptMetadataDir(run.canonical.projectDir, 'run1');
		expect(finalization.keptMetadata).toEqual({ changed: 0, deleted: 1, dir });
		expect(await keptFiles(dir)).toEqual(['deleted.txt']);
		expect(await readFile(join(dir, 'deleted.txt'), 'utf8')).toBe('screen-map.md\n');
	});

	test('keeps nothing when the run changed only volatile state', async () => {
		const run = await discardedRun('volatile-only', false);
		// The copy of the fixture a live check ran on is as disposable.
		const appData = join(run.worktree.dir, '.aidd', 'runtime', 'app-data', 'copy');
		await mkdir(appData, { recursive: true });
		await writeFile(join(appData, 'note.md'), 'synthetic');

		const finalization = await finalize(run);

		expect(finalization.keptMetadata).toBeUndefined();
		expect(existsSync(keptMetadataDir(run.canonical.projectDir, 'run1'))).toBe(false);
		expect(finalization.teardown?.kind).toBe('removed');
	});

	test('copies before a teardown git refuses, and the worktree stays', async () => {
		const run = await discardedRun('refused');
		await git(run.canonical.projectDir, ['worktree', 'lock', run.worktree.dir]);
		const before = await canonicalStore(run.canonical.projectDir);

		const finalization = await finalize(run);

		expect(finalization.teardown?.kind).toBe('kept');
		expect(existsSync(run.worktree.dir)).toBe(true);
		expect(finalization.keptMetadata?.changed).toBe(2);
		expect(await keptFiles(keptMetadataDir(run.canonical.projectDir, 'run1'))).toHaveLength(3);
		expect(await canonicalStore(run.canonical.projectDir)).toEqual(before);
		await git(run.canonical.projectDir, ['worktree', 'unlock', run.worktree.dir]);
	});

	// A process whose working folder is inside the checkout stops Windows deleting that folder, so
	// git deletes the rest and fails partway, as keep.md run 13's removal did.
	test.skipIf(process.platform !== 'win32')(
		'copies before a teardown that stops partway',
		async () => {
			const run = await discardedRun('partial');
			const held = join(run.worktree.dir, 'held');
			await mkdir(held);
			const holder = Bun.spawn([process.execPath, '-e', 'setTimeout(() => {}, 60000)'], {
				cwd: held,
				stdout: 'ignore',
			});
			try {
				const before = await canonicalStore(run.canonical.projectDir);

				const finalization = await finalize(run);

				expect(finalization.teardown?.kind).toBe('partial');
				expect(finalization.keptMetadata?.changed).toBe(2);
				const dir = keptMetadataDir(run.canonical.projectDir, 'run1');
				expect(await keptFiles(dir)).toHaveLength(3);
				expect(await canonicalStore(run.canonical.projectDir)).toEqual(before);
			} finally {
				holder.kill();
				await holder.exited;
			}
		},
	);

	test('keeps the worktree when the copy fails', async () => {
		const run = await discardedRun('copy-fails');
		// A file where the run's evidence folder goes makes the copy fail.
		await mkdir(join(run.canonical.projectDir, '.aidd', 'reports', 'evidence', 'runs'), {
			recursive: true,
		});
		await writeFile(
			keptMetadataDir(run.canonical.projectDir, 'run1').replace(/[\\/]metadata$/, ''),
			'x',
		);

		const finalization = await finalize(run);

		expect(finalization.metadataKeepFailed?.dir).toBe(run.worktree.dir);
		expect(finalization.keptMetadata).toBeUndefined();
		expect(finalization.teardown).toBeUndefined();
		expect(existsSync(join(run.worktree.dir, '.aidd', 'CHANGELOG.md'))).toBe(true);
	});

	test('keeps the worktree when its .aidd cannot be listed', async () => {
		const run = await discardedRun('source-unlisted', false);
		// A file where the folder was: listing it fails with ENOTDIR, not ENOENT, so it must not
		// read as a run that changed nothing.
		await removeTempTree(join(run.worktree.dir, '.aidd'));
		await writeFile(join(run.worktree.dir, '.aidd'), 'not a folder');

		const finalization = await finalize(run);

		expect(finalization.metadataKeepFailed?.dir).toBe(run.worktree.dir);
		expect(finalization.keptMetadata).toBeUndefined();
		expect(finalization.teardown).toBeUndefined();
		expect(existsSync(run.worktree.dir)).toBe(true);
	});

	test('counts every seeded file deleted when the run removed its .aidd', async () => {
		const run = await discardedRun('source-absent', false);
		await removeTempTree(join(run.worktree.dir, '.aidd'));

		const finalization = await finalize(run);

		const dir = keptMetadataDir(run.canonical.projectDir, 'run1');
		expect(finalization.keptMetadata).toEqual({ changed: 0, deleted: 3, dir });
		expect(await readFile(join(dir, 'deleted.txt'), 'utf8')).toBe(
			`${featurePath}\nold-notes.md\nscreen-map.md\n`,
		);
		expect(finalization.teardown?.kind).toBe('removed');
	});

	test('a merged run writes back as before and keeps no copy', async () => {
		const run = await discardedRun('merged');

		const finalization = await finalize(run, orchestratorExitCodes.success);

		expect(finalization.mergeStatus).toBe('noop');
		expect(finalization.keptMetadata).toBeUndefined();
		expect(existsSync(keptMetadataDir(run.canonical.projectDir, 'run1'))).toBe(false);
		const canonicalAidd = join(run.canonical.projectDir, '.aidd');
		expect(await readFile(join(canonicalAidd, 'CHANGELOG.md'), 'utf8')).toBe('## run entry\n');
		expect(existsSync(join(canonicalAidd, 'old-notes.md'))).toBe(false);
	});
});
