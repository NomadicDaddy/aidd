import { afterAll, describe, expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import { stampRunClose } from '../../cli/src/orchestrator/run/run-close-stamp.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import {
	acceptedRun,
	agentCompleted,
	agentFutureStamp,
	commitFiles,
	featureId,
	git,
	inPlacePlan,
	makeProject,
} from './_helpers/run-close-fixture.ts';

const roots: string[] = [];
afterAll(async () => {
	for (const root of roots) await removeTempTree(root);
});

async function fixtureRoot(name: string): Promise<string> {
	const root = await testTempDir(`run-close-stamp-${name}`);
	roots.push(root);
	return root;
}

const success = orchestratorExitCodes.success;

describe('stampRunClose in place', () => {
	test('dates the record from aidd and files the paths the run committed', async () => {
		const { projectDir, store } = await makeProject(await fixtureRoot('basic'));
		await store.writeFeature(agentCompleted({ affectedFiles: ['base.ts', 'gone.ts'] }));
		const hash = await commitFiles(
			projectDir,
			{ 'src/feature.ts': 'export const a = 1;\n', 'src/removed.ts': 'x\n' },
			'feature work',
		);
		const removal = await (async () => {
			await rm(join(projectDir, 'src', 'removed.ts'));
			await git(projectDir, ['add', '-A']);
			await git(projectDir, ['commit', '-q', '-m', 'drop removed']);
			return await git(projectDir, ['rev-parse', 'HEAD']);
		})();
		const before = Date.now();
		const acc = acceptedRun({
			hashes: [hash, removal],
			reportedPaths: [join(projectDir, 'src', 'feature.ts'), 'src/removed.ts'],
		});

		const note = await stampRunClose(
			{ store },
			inPlacePlan(projectDir),
			acc,
			'completed',
			success,
		);

		const record = await store.readFeature(featureId);
		expect(record.completedAt).not.toBe(agentFutureStamp);
		expect(Date.parse(record.completedAt as string)).toBeGreaterThanOrEqual(before);
		expect(Date.parse(record.completedAt as string)).toBeLessThanOrEqual(Date.now());
		expect(record.updatedAt).toBe(record.completedAt);
		// The existing list is kept, the run's paths are added, and a path no longer on disk
		// (gone.ts, and the removed file) is dropped.
		expect(record.affectedFiles).toEqual(['base.ts', 'src/feature.ts']);
		expect(note).toContain(`affectedFiles on ${featureId}`);
		expect(note).toContain('aidd set completedAt and updatedAt');
	});

	test('keeps a quoted, non-ASCII name exactly as git stores it', async () => {
		const { projectDir, store } = await makeProject(await fixtureRoot('quoted'));
		const name = 'src/naïve file.ts';
		const hash = await commitFiles(projectDir, { [name]: 'x\n' }, 'unicode name');
		const acc = acceptedRun({ hashes: [hash], reportedPaths: [join(projectDir, name)] });

		await stampRunClose({ store }, inPlacePlan(projectDir), acc, 'completed', success);

		expect((await store.readFeature(featureId)).affectedFiles).toEqual([name]);
	});

	// Path evidence, not authorship: a concurrent commit inside the iteration's range to a path the
	// run never recorded and never named stays out. A path the run named in a command counts.
	test('leaves out a concurrent commit to a path the run never recorded or named', async () => {
		const { projectDir, store } = await makeProject(await fixtureRoot('concurrent'));
		const own = await commitFiles(projectDir, { 'src/own.ts': 'x\n' }, 'run work');
		const theirs = await commitFiles(
			projectDir,
			{ 'src/theirs.ts': 'y\n', 'src/named.ts': 'z\n' },
			'concurrent session',
		);
		const acc = acceptedRun({ hashes: [own, theirs], reportedPaths: ['src/own.ts'] });
		acc.commandsRun.add('bun test src/named.ts');

		await stampRunClose({ store }, inPlacePlan(projectDir), acc, 'completed', success);

		expect((await store.readFeature(featureId)).affectedFiles).toEqual([
			'src/named.ts',
			'src/own.ts',
		]);
	});

	// The git fallback's paths never reach the reported set (mode-file-changes.ts), so a shell-only
	// backend's commit in a shared checkout has no evidence of its own.
	test('in place, a committed path with no recorded evidence is not filed', async () => {
		const { projectDir, store } = await makeProject(await fixtureRoot('no-evidence-in-place'));
		const hash = await commitFiles(projectDir, { 'src/shell.ts': 'x\n' }, 'shell-only backend');
		const acc = acceptedRun({ hashes: [hash] });

		const note = await stampRunClose(
			{ store },
			inPlacePlan(projectDir),
			acc,
			'completed',
			success,
		);

		expect((await store.readFeature(featureId)).affectedFiles).toBeUndefined();
		expect(note).toContain(`no attributable files, affectedFiles left unset on ${featureId}`);
	});

	// A glob names files and is never a path on disk, so the existence check must not drop it.
	test('keeps a listed glob as given', async () => {
		const { projectDir, store } = await makeProject(await fixtureRoot('glob'));
		await store.writeFeature(
			agentCompleted({ affectedFiles: ['skills/*/SKILL.md', 'snapshots/*-initializer.md'] }),
		);
		const hash = await commitFiles(projectDir, { 'src/a.ts': 'x\n' }, 'work');
		const acc = acceptedRun({ hashes: [hash], reportedPaths: ['src/a.ts'] });

		await stampRunClose({ store }, inPlacePlan(projectDir), acc, 'completed', success);

		expect((await store.readFeature(featureId)).affectedFiles).toEqual([
			'skills/*/SKILL.md',
			'snapshots/*-initializer.md',
			'src/a.ts',
		]);
	});

	// A path git reported is a literal, so glob characters in its name never spare it the existence
	// check: deleted by a later commit, it is dropped, whether or not the record also lists it.
	describe('a committed path with glob characters in its name', () => {
		async function deletedAfterAdding(name: string, listed: string[]) {
			const { projectDir, store } = await makeProject(await fixtureRoot(name));
			await store.writeFeature(agentCompleted({ affectedFiles: listed }));
			const added = await commitFiles(
				projectDir,
				{ 'src/file[1].ts': 'x\n', 'src/kept[2].ts': 'y\n' },
				'add',
			);
			await git(projectDir, ['rm', '-q', '--', 'src/file[1].ts']);
			await git(projectDir, ['commit', '-q', '-m', 'delete']);
			const deleted = await git(projectDir, ['rev-parse', 'HEAD']);
			const acc = acceptedRun({
				hashes: [added, deleted],
				reportedPaths: ['src/file[1].ts', 'src/kept[2].ts'],
			});
			await stampRunClose({ store }, inPlacePlan(projectDir), acc, 'completed', success);
			return (await store.readFeature(featureId)).affectedFiles;
		}

		test('is dropped when a later commit deletes it', async () => {
			expect(await deletedAfterAdding('literal-add-delete', [])).toEqual(['src/kept[2].ts']);
		});

		test('is dropped even when the record also lists it', async () => {
			expect(
				await deletedAfterAdding('literal-listed', ['skills/*/SKILL.md', 'src/file[1].ts']),
			).toEqual(['skills/*/SKILL.md', 'src/kept[2].ts']);
		});
	});

	// The deletion alone is git's proof the listed string is a path, so a listed entry the run only
	// deleted is dropped, and the deletion itself adds nothing to the list.
	test('a listed glob-named file the run only deleted is dropped', async () => {
		const { projectDir, store } = await makeProject(await fixtureRoot('literal-delete-only'));
		await commitFiles(projectDir, { 'src/file[1].ts': 'x\n' }, 'before the run');
		await store.writeFeature(
			agentCompleted({ affectedFiles: ['snapshots/*-initializer.md', 'src/file[1].ts'] }),
		);
		await git(projectDir, ['rm', '-q', '--', 'src/file[1].ts']);
		await git(projectDir, ['commit', '-q', '-m', 'delete']);
		const deleted = await git(projectDir, ['rev-parse', 'HEAD']);
		const acc = acceptedRun({ hashes: [deleted], reportedPaths: ['src/file[1].ts'] });

		await stampRunClose({ store }, inPlacePlan(projectDir), acc, 'completed', success);

		expect((await store.readFeature(featureId)).affectedFiles).toEqual([
			'snapshots/*-initializer.md',
		]);
	});

	test('a metadata-only completion leaves affectedFiles unset rather than inventing one', async () => {
		const { projectDir, store } = await makeProject(await fixtureRoot('metadata-only'));
		await store.writeFeature(agentCompleted({ affectedFiles: ['never-existed.ts'] }));
		const acc = acceptedRun({ hashes: [] });

		const note = await stampRunClose(
			{ store },
			inPlacePlan(projectDir),
			acc,
			'completed',
			success,
		);

		const record = await store.readFeature(featureId);
		expect(record).not.toHaveProperty('affectedFiles');
		expect(record.updatedAt).not.toBe(agentFutureStamp);
		expect(note).toContain('affectedFiles left unset');
	});
});

describe('stampRunClose stamps nothing unless the run closed successfully', () => {
	for (const [label, stopReason, exitCode] of [
		['a failed run', 'exit_error', orchestratorExitCodes.generalError],
		['a stopped run', 'stop_requested', success],
		['a parked merge', 'merge_conflict_parked', orchestratorExitCodes.mergeConflictParked],
		['a flailing run', 'flailing', orchestratorExitCodes.flailing],
	] as const) {
		test(label, async () => {
			const { projectDir, store } = await makeProject(await fixtureRoot(stopReason));
			const hash = await commitFiles(projectDir, { 'src/a.ts': 'x\n' }, 'work');
			const acc = acceptedRun({ hashes: [hash], reportedPaths: ['src/a.ts'] });

			const note = await stampRunClose(
				{ store },
				inPlacePlan(projectDir),
				acc,
				stopReason,
				exitCode,
			);

			expect(note).toBeUndefined();
			expect(await store.readFeature(featureId)).toMatchObject({
				completedAt: agentFutureStamp,
				updatedAt: agentFutureStamp,
			});
			expect(await store.readFeature(featureId)).not.toHaveProperty('affectedFiles');
		});
	}
});
