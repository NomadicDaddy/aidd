import { describe, expect, test } from 'bun:test';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { executePlan } from '../../shared/src/metadata/records/execute.ts';
import { planChange } from '../../shared/src/metadata/records/plan-change.ts';
import { planIntake } from '../../shared/src/metadata/records/plan-intake.ts';
import { planRemove } from '../../shared/src/metadata/records/plan-remove.ts';
import { readProjectSnapshot } from '../../shared/src/metadata/records/snapshot.ts';
import { RecordPublishFailure, RecordRefusal } from '../../shared/src/metadata/records/types.ts';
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
});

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
