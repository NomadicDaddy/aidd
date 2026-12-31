import { describe, expect, test } from 'bun:test';
import { type FileHandle, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { executePlan } from '../../shared/src/metadata/records/execute.ts';
import { nodePublishIo } from '../../shared/src/metadata/records/publish.ts';
import {
	RecordCleanupIncomplete,
	RecordPublishFailure,
} from '../../shared/src/metadata/records/types.ts';
import {
	expectAll,
	intakeTrash,
	preparedApply,
	projectState,
	sha,
} from '../_helpers/records-project.ts';

// Morticia's two non-blocking findings on 9e86cbcb: the error a caller sees is the one that
// happened, not one raised while cleaning up after it.

const leftoverStage = 'roadmap.json.records-stage';
/** The record folder intakeTrash's apply creates; its stage is the first one written. */
const newFolder = 'features/trash';

describe('aidd records: cleanup never replaces the failure it follows', () => {
	test('a stage write that fails is reported even when closing its handle fails too', async () => {
		const run = await preparedApply(intakeTrash);
		const writeStage = async (handle: FileHandle): Promise<void> => {
			await handle.close();
			handle.close = (): Promise<void> =>
				Promise.reject(new Error('the close failed as well'));
			throw new Error('the stage write failed');
		};
		await expect(
			executePlan(run.snapshot, run.plan, {
				apply: true,
				archive: run.archive,
				expect: expectAll(run.plan),
				io: { ...nodePublishIo, writeStage },
			}),
		).rejects.toThrow(/the stage write failed/u);
		expect(await projectState(run.project)).toEqual(run.before);
	});

	test('a stage whose flush fails is never published', async () => {
		const run = await preparedApply(intakeTrash);
		const renamed: string[] = [];
		const writeStage = async (handle: FileHandle, content: string): Promise<void> => {
			await handle.writeFile(content);
			handle.sync = () => Promise.reject(new Error('the flush failed'));
		};
		const rename = (_from: string, to: string): Promise<void> => {
			renamed.push(to);
			return Promise.resolve();
		};
		await expect(
			executePlan(run.snapshot, run.plan, {
				apply: true,
				archive: run.archive,
				expect: expectAll(run.plan),
				io: { ...nodePublishIo, rename, writeStage },
			}),
		).rejects.toThrow(/the flush failed/u);
		expect(renamed).toEqual([]);
		expect(await projectState(run.project)).toEqual(run.before);
	});

	test('a stage that will not come out after a confirmed restore keeps the publish failure', async () => {
		const run = await preparedApply(intakeTrash);
		const io = {
			...nodePublishIo,
			// The roadmap stage becomes a folder holding a file, which a plain rm cannot remove.
			rename: async (from: string, to: string): Promise<void> => {
				if (!to.endsWith('roadmap.json')) return nodePublishIo.rename(from, to);
				await rm(from);
				await mkdir(from);
				await writeFile(join(from, 'held'), 'kept open');
				throw new Error('the roadmap rename was refused');
			},
		};
		const failure = await executePlan(run.snapshot, run.plan, {
			apply: true,
			archive: run.archive,
			expect: expectAll(run.plan),
			io,
		}).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(RecordPublishFailure);
		expect((failure as RecordPublishFailure).path).toBe('roadmap.json');
		const after = await projectState(run.project);
		const live = [...after].filter(
			([path]) => !path.startsWith('reports/') && !path.startsWith(leftoverStage),
		);
		expect(new Map(live)).toEqual(run.before);
		expect(after.has(`${leftoverStage}/held`)).toBe(true);
		expect((failure as RecordPublishFailure).leftovers).toEqual([`.aidd/${leftoverStage}`]);
	});

	test('every stage removal is tried after a confirmed restore, and each one left is listed', async () => {
		const run = await preparedApply(intakeTrash);
		const io = {
			...nodePublishIo,
			// The first stage, the new record's, becomes a folder holding a file and is refused.
			rename: async (from: string, to: string): Promise<void> => {
				if (!to.endsWith('feature.json')) return nodePublishIo.rename(from, to);
				await rm(from);
				await mkdir(from);
				await writeFile(join(from, 'held'), 'kept open');
				throw new Error('the record rename was refused');
			},
		};
		const failure = await executePlan(run.snapshot, run.plan, {
			apply: true,
			archive: run.archive,
			expect: expectAll(run.plan),
			io,
		}).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(RecordPublishFailure);
		expect(((failure as Error).cause as Error).message).toBe('the record rename was refused');
		const stuck = `${newFolder}/feature.json.records-stage`;
		expect((failure as RecordPublishFailure).leftovers).toEqual([`.aidd/${stuck}`]);
		// The roadmap's stage, after the stuck one, was still removed.
		const after = await projectState(run.project);
		expect(after.has(leftoverStage)).toBe(false);
		expect(after.has(`${stuck}/held`)).toBe(true);
	});

	test('a stage that will not come out after a failed write keeps the write failure', async () => {
		const run = await preparedApply(intakeTrash);
		const metadataDir = join(run.project, '.aidd');
		let stage = '';
		// The stage is closed, then becomes a folder holding a file, which a plain rm cannot remove.
		const writeStage = async (handle: FileHandle): Promise<void> => {
			await handle.close();
			const entries = await readdir(metadataDir, { recursive: true });
			stage =
				entries.find((entry) => entry.endsWith('.records-stage'))?.replaceAll('\\', '/') ??
				'';
			await rm(join(metadataDir, stage));
			await mkdir(join(metadataDir, stage));
			await writeFile(join(metadataDir, stage, 'held'), 'kept open');
			throw new Error('the stage write failed');
		};
		const failure = await executePlan(run.snapshot, run.plan, {
			apply: true,
			archive: run.archive,
			expect: expectAll(run.plan),
			io: { ...nodePublishIo, writeStage },
		}).catch((error: unknown) => error);
		expect(stage).toBe(`${newFolder}/feature.json.records-stage`);
		expect(failure).toBeInstanceOf(RecordCleanupIncomplete);
		expect(((failure as Error).cause as Error).message).toBe('the stage write failed');
		// The folder this apply created stays too, since the stage is in it, and is listed as left.
		expect((failure as RecordCleanupIncomplete).leftovers).toEqual([
			`.aidd/${stage}`,
			`.aidd/${newFolder}`,
		]);
		const after = await projectState(run.project);
		const live = [...after].filter(([path]) => !path.startsWith(stage));
		expect(new Map(live)).toEqual(run.before);
	});

	test('a folder this apply created is kept and reported when another writer added to it', async () => {
		const run = await preparedApply(intakeTrash);
		const foreign = join(run.project, '.aidd', newFolder, 'notes.md');
		const writeStage = async (handle: FileHandle): Promise<void> => {
			await handle.close();
			await writeFile(foreign, 'written by someone else');
			throw new Error('the stage write failed');
		};
		const failure = await executePlan(run.snapshot, run.plan, {
			apply: true,
			archive: run.archive,
			expect: expectAll(run.plan),
			io: { ...nodePublishIo, writeStage },
		}).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(RecordCleanupIncomplete);
		expect(((failure as Error).cause as Error).message).toBe('the stage write failed');
		expect((failure as RecordCleanupIncomplete).leftovers).toEqual([`.aidd/${newFolder}`]);
		const expected = new Map(run.before);
		expected.set(`${newFolder}/notes.md`, sha('written by someone else'));
		expect(await projectState(run.project)).toEqual(expected);
	});
});
