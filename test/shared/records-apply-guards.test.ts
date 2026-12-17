import { describe, expect, test } from 'bun:test';
import { type FileHandle, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { withMetadataWriteClaim } from '../../shared/src/metadata/metadata-write-claim.ts';
import { executePlan } from '../../shared/src/metadata/records/execute.ts';
import { planChange } from '../../shared/src/metadata/records/plan-change.ts';
import { planIntake } from '../../shared/src/metadata/records/plan-intake.ts';
import { planRemove } from '../../shared/src/metadata/records/plan-remove.ts';
import { nodePublishIo } from '../../shared/src/metadata/records/publish.ts';
import { readProjectSnapshot } from '../../shared/src/metadata/records/snapshot.ts';
import {
	type FileChange,
	RecordPublishFailure,
	RecordRefusal,
	RecordRestoreFailure,
} from '../../shared/src/metadata/records/types.ts';
import { git } from '../cli/_helpers/held-run-fixture.ts';
import {
	expectAll,
	intakeTrash,
	NOW,
	preparedApply,
	projectState,
	recordsProject,
	sha,
} from '../_helpers/records-project.ts';

// The guards Roger's and Morticia's review of 756a95b1 asked for (#88567, #88570, #88574): the
// whole validated state rechecked under the lease, cleanup limited to what this apply created,
// verification inside the rollback, no apply without a roadmap, and the intake id held to the
// store's pattern.

const untouched = (project: string): string =>
	join(project, '.aidd', 'features', 'pin-notes', 'feature.json');

describe('aidd records: the state validation used is rechecked under the lease', () => {
	test('an edit to a record the plan does not touch, after planning, refuses the apply', async () => {
		const run = await preparedApply(intakeTrash);
		await writeFile(untouched(run.project), '{"edited":"by someone else"}\n');
		const edited = await projectState(run.project);
		await expect(
			executePlan(run.snapshot, run.plan, {
				apply: true,
				archive: run.archive,
				expect: expectAll(run.plan),
			}),
		).rejects.toThrow(
			/changed after the plan was made \(features\/pin-notes\/feature\.json\)/u,
		);
		expect(await projectState(run.project)).toEqual(edited);
	});

	test('an edit under way when the apply starts is waited for, then refuses it', async () => {
		const run = await preparedApply(intakeTrash);
		// Only a git project has runs that publish, so only there do writers take the claim.
		await git(run.project, ['init', '-q']);
		const other = join(run.project, '.aidd/features/notes-grid/feature.json');
		let applying: Promise<unknown> | undefined;
		await withMetadataWriteClaim(run.project, async () => {
			const read = JSON.parse(await readFile(other, 'utf8')) as object;
			applying = executePlan(run.snapshot, run.plan, {
				apply: true,
				archive: run.archive,
				expect: expectAll(run.plan),
			}).catch((err: unknown) => err);
			// Long enough for an apply that didn't wait to have written.
			await Bun.sleep(1000);
			expect(await projectState(run.project)).toEqual(run.before);
			await writeFile(other, `${JSON.stringify({ ...read, note: 'mine' }, null, '\t')}\n`);
		});
		expect(await applying).toBeInstanceOf(RecordRefusal);
		expect(await readFile(other, 'utf8')).toContain('mine');
	});

	test('the same edit landing after staging, before publish, is caught too', async () => {
		const run = await preparedApply(intakeTrash);
		const beforePublish = (): Promise<void> =>
			writeFile(untouched(run.project), '{"edited":"late"}\n');
		await expect(
			executePlan(run.snapshot, run.plan, {
				apply: true,
				archive: run.archive,
				beforePublish,
				expect: expectAll(run.plan),
			}),
		).rejects.toThrow(/changed after the plan was made/u);
		const after = await projectState(run.project);
		const expected = new Map(run.before);
		expected.set('features/pin-notes/feature.json', sha('{"edited":"late"}\n'));
		expect(after).toEqual(expected);
		expect(await readdir(join(run.project, '.aidd', 'features'))).not.toContain('trash');
	});

	test('a change to the app version validation read refuses the apply', async () => {
		const run = await preparedApply(intakeTrash);
		await writeFile(join(run.project, 'package.json'), '{"version":"9.9.9"}\n');
		await expect(
			executePlan(run.snapshot, run.plan, {
				apply: true,
				archive: run.archive,
				expect: expectAll(run.plan),
			}),
		).rejects.toThrow(/changed after the plan was made \(the app version\)/u);
		expect(await readdir(join(run.project, '.aidd', 'features'))).not.toContain('trash');
	});
});

describe('aidd records: a refusal removes only what this apply created', () => {
	test('a stage another operation left is kept, and this apply leaves nothing', async () => {
		const run = await preparedApply(intakeTrash);
		const leftover = join(run.project, '.aidd', 'roadmap.json.records-stage');
		await writeFile(leftover, 'evidence from a failed restore');
		const withLeftover = await projectState(run.project);
		await expect(
			executePlan(run.snapshot, run.plan, {
				apply: true,
				archive: run.archive,
				expect: expectAll(run.plan),
			}),
		).rejects.toThrow(/roadmap\.json\.records-stage already exists and is kept/u);
		expect(await projectState(run.project)).toEqual(withLeftover);
		expect(await readdir(join(run.project, '.aidd', 'features'))).not.toContain('trash');
	});

	test('an archive folder that already exists is kept, and the apply refuses', async () => {
		const run = await preparedApply(intakeTrash);
		const archive = join(run.project, '.aidd', run.archive);
		await mkdir(archive, { recursive: true });
		await writeFile(join(archive, 'manifest.json'), '{"earlier":"operation"}\n');
		const withArchive = await projectState(run.project);
		await expect(
			executePlan(run.snapshot, run.plan, {
				apply: true,
				archive: run.archive,
				expect: expectAll(run.plan),
			}),
		).rejects.toThrow(/already exists and is kept/u);
		expect(await projectState(run.project)).toEqual(withArchive);
	});

	test('a stage write that fails after the stage was created leaves nothing behind', async () => {
		const run = await preparedApply(intakeTrash);
		let writes = 0;
		const writeStage = async (handle: FileHandle, content: string): Promise<void> => {
			writes += 1;
			if (writes < 2) return handle.writeFile(content);
			await handle.writeFile(content.slice(0, 5));
			throw new Error('the disk filled part-way through a stage');
		};
		await expect(
			executePlan(run.snapshot, run.plan, {
				apply: true,
				archive: run.archive,
				expect: expectAll(run.plan),
				io: { ...nodePublishIo, writeStage },
			}),
		).rejects.toThrow(/the disk filled part-way/u);
		expect(writes).toBe(2);
		expect(await projectState(run.project)).toEqual(run.before);
		expect(await readdir(join(run.project, '.aidd', 'features'))).not.toContain('trash');
	});
});

/** A rename that publishes, then leaves roadmap.json as a folder no read can confirm. */
async function renameLeavingUnreadableRoadmap(from: string, to: string): Promise<void> {
	await rename(from, to);
	if (!to.endsWith('roadmap.json')) return;
	await rm(to);
	await mkdir(to);
}

describe('aidd records: verification is part of the transaction', () => {
	test('a publish that reports success with the wrong bytes is rolled back', async () => {
		const run = await preparedApply(intakeTrash);
		const io = {
			rename: async (from: string, to: string): Promise<void> => {
				await rename(from, to);
				if (to.endsWith('roadmap.json')) await writeFile(to, 'not what was planned');
			},
			rm: (path: string): Promise<void> => rm(path),
		};
		await expect(
			executePlan(run.snapshot, run.plan, {
				apply: true,
				archive: run.archive,
				expect: expectAll(run.plan),
				io,
			}),
		).rejects.toThrow(RecordPublishFailure);
		const after = await projectState(run.project);
		const live = [...after].filter(([path]) => !path.startsWith('reports/'));
		expect(new Map(live)).toEqual(run.before);
		expect(after.has(`${run.archive}/manifest.json`)).toBe(true);
	});

	test('a published file that cannot be read back is rolled back like a mismatch', async () => {
		const run = await preparedApply(intakeTrash);
		const restore = async (metadataDir: string, archive: string, change: FileChange) => {
			const target = join(metadataDir, change.path);
			await removeTempTree(target);
			if (change.before !== null) await writeFile(target, change.before);
			expect(archive).toBe(run.archive);
		};
		const failure = await executePlan(run.snapshot, run.plan, {
			apply: true,
			archive: run.archive,
			expect: expectAll(run.plan),
			io: { ...nodePublishIo, rename: renameLeavingUnreadableRoadmap, restore },
		}).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(RecordPublishFailure);
		expect((failure as RecordPublishFailure).path).toBe('roadmap.json');
		expect((failure as Error).message).toContain('could not be read back to verify it');
		const live = [...(await projectState(run.project))].filter(
			([path]) => !path.startsWith('reports/'),
		);
		expect(new Map(live)).toEqual(run.before);
	});

	test('a restore that cannot be read back keeps the evidence and names the path', async () => {
		const run = await preparedApply(intakeTrash);
		const failure = await executePlan(run.snapshot, run.plan, {
			apply: true,
			archive: run.archive,
			expect: expectAll(run.plan),
			io: { ...nodePublishIo, rename: renameLeavingUnreadableRoadmap },
		}).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(RecordRestoreFailure);
		expect((failure as Error).message).toContain(
			'roadmap.json (unverified: it could not be read',
		);
		expect((failure as RecordRestoreFailure).steps.join('\n')).toContain(
			`copy .aidd/${run.archive}/files/roadmap.json over .aidd/roadmap.json`,
		);
		expect((await projectState(run.project)).has(`${run.archive}/manifest.json`)).toBe(true);
	});
});

describe('aidd records: criterion 6 and the intake id', () => {
	test('with no roadmap.json, every operation refuses, removal included', async () => {
		const project = await recordsProject();
		await rm(join(project, '.aidd', 'roadmap.json'));
		const snapshot = await readProjectSnapshot(project);
		const plans = [
			planRemove(snapshot, 'pin-notes'),
			Promise.resolve(
				planChange(snapshot, { feature: 'pin-notes', set: { title: 'x' } }, NOW),
			),
		];
		for (const plan of plans) {
			await expect(
				executePlan(snapshot, await plan, {
					apply: false,
					archive: 'x',
					expect: new Map(),
				}),
			).rejects.toThrow(/roadmap\.json: missing/u);
		}
	});

	test('an intake id that is not a slug is refused before any path is built', async () => {
		const snapshot = await readProjectSnapshot(await recordsProject());
		for (const id of ['../escaped', '..\\..\\escaped', '..', '.', 'a/b', 'a.b', 'A b']) {
			const record = JSON.stringify({ id, title: 't' });
			const refusal = await planIntake(snapshot, { milestone: 'MVP', record }, NOW).catch(
				(error: unknown) => error,
			);
			expect(refusal).toBeInstanceOf(RecordRefusal);
			expect((refusal as RecordRefusal).message).toContain('is not a record id');
		}
	});
});
