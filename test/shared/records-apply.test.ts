import { describe, expect, test } from 'bun:test';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { acquireCheckoutLease } from '../../shared/src/metadata/checkout-leases.ts';
import { executePlan } from '../../shared/src/metadata/records/execute.ts';
import { expectedFlags } from '../../shared/src/metadata/records/guards.ts';
import { planChange } from '../../shared/src/metadata/records/plan-change.ts';
import { planIntake } from '../../shared/src/metadata/records/plan-intake.ts';
import { planFold, planRemove } from '../../shared/src/metadata/records/plan-remove.ts';
import { archiveFolder, type PublishIo } from '../../shared/src/metadata/records/publish.ts';
import { readProjectSnapshot } from '../../shared/src/metadata/records/snapshot.ts';
import {
	type RecordPlan,
	RecordPublishFailure,
	RecordRefusal,
	RecordRestoreFailure,
} from '../../shared/src/metadata/records/types.ts';
import { NOW, projectState, recordsProject } from '../_helpers/records-project.ts';

const FINDING = 'remediation-20261201-say-what-failed';

/** The `--expect` map a caller who read the plan's files would pass. */
function expectAll(plan: RecordPlan): Map<string, string> {
	return new Map(
		expectedFlags(plan.changes).map((flag) => {
			const [path, hash] = flag.replace('--expect ', '').split('=');
			return [path ?? '', hash ?? ''];
		}),
	);
}

async function prepared(make: (project: string) => Promise<RecordPlan>) {
	const project = await recordsProject();
	const plan = await make(project);
	const snapshot = await readProjectSnapshot(project);
	const archive = await archiveFolder(snapshot.metadataDir, plan.operation, plan.id, NOW);
	return { archive, before: await projectState(project), plan, project, snapshot };
}

const intake = async (project: string): Promise<RecordPlan> =>
	planIntake(
		await readProjectSnapshot(project),
		{
			milestone: 'MVP',
			record: JSON.stringify({
				category: 'ui',
				dependencies: [],
				description: 'd',
				id: 'trash',
				passes: false,
				spec: '1. Verify x.',
				status: 'backlog',
				title: 'Trash',
			}),
		},
		NOW,
	);
const fold = async (project: string): Promise<RecordPlan> =>
	planFold(
		await readProjectSnapshot(project),
		{
			finding: FINDING,
			spec: '1. Verify the grid.\n2. Verify a failed save names the note.',
			target: 'notes-grid',
		},
		{ archive: 'reports/records/2026-12-07-fold-x', now: NOW },
	);

/** Publish io that fails the n-th call (1-based) and otherwise does the real thing. */
function failingIo(failAt: number): PublishIo {
	let calls = 0;
	const step = async (real: () => Promise<void>): Promise<void> => {
		calls++;
		if (calls === failAt) throw new Error('forced failure');
		await real();
	};
	return {
		rename: (from, to) => step(() => rename(from, to)),
		rm: (path) => step(() => rm(path)),
	};
}

describe('aidd records: apply', () => {
	test('check-only writes nothing', async () => {
		const run = await prepared(intake);
		const result = await executePlan(run.snapshot, run.plan, {
			apply: false,
			archive: run.archive,
			expect: new Map(),
		});
		expect(result.applied).toBe(false);
		expect(await projectState(run.project)).toEqual(run.before);
	});

	test('an applied intake publishes both files and archives what it replaced', async () => {
		const run = await prepared(intake);
		await executePlan(run.snapshot, run.plan, {
			apply: true,
			archive: run.archive,
			expect: expectAll(run.plan),
		});
		const after = await projectState(run.project);
		expect(after.has('features/trash/feature.json')).toBe(true);
		expect(after.get(`${run.archive}/files/roadmap.json`)).toBe(run.before.get('roadmap.json'));
		expect(after.has(`${run.archive}/manifest.json`)).toBe(true);
	});

	test('each refusal leaves every file byte-identical and nothing staged or archived', async () => {
		const cases: [
			string,
			(run: Awaited<ReturnType<typeof prepared>>) => Promise<Map<string, string>>,
		][] = [
			['no --expect', () => Promise.resolve(new Map())],
			[
				'a stale --expect',
				(run) =>
					Promise.resolve(
						new Map([...expectAll(run.plan)].map(([path]) => [path, 'absent'])),
					),
			],
			[
				'an active run',
				async (run) => {
					await mkdir(join(run.project, '.aidd', 'active-runs'), { recursive: true });
					await writeFile(join(run.project, '.aidd', 'active-runs', 'run-x.json'), '{}');
					return expectAll(run.plan);
				},
			],
		];
		for (const [, arrange] of cases) {
			const run = await prepared(intake);
			const expect_ = await arrange(run);
			const before = await projectState(run.project);
			await expect(
				executePlan(run.snapshot, run.plan, {
					apply: true,
					archive: run.archive,
					expect: expect_,
				}),
			).rejects.toThrow(RecordRefusal);
			expect(await projectState(run.project)).toEqual(before);
		}
	});

	test('a run that appears after the first check, before publish, is not overwritten', async () => {
		const run = await prepared(intake);
		const runs = join(run.project, '.aidd', 'active-runs');
		const beforePublish = async (): Promise<void> => {
			await mkdir(runs, { recursive: true });
			await writeFile(join(runs, 'late.json'), '{}');
		};
		await expect(
			executePlan(run.snapshot, run.plan, {
				apply: true,
				archive: run.archive,
				beforePublish,
				expect: expectAll(run.plan),
			}),
		).rejects.toThrow(/run is active/u);
		await rm(runs, { force: true, recursive: true });
		expect(await projectState(run.project)).toEqual(run.before);
	});

	test('a concurrent writer holding the checkout lease refuses the apply', async () => {
		const run = await prepared(intake);
		const held = await acquireCheckoutLease({
			executionDir: run.project,
			pid: process.pid,
			runId: 'other-writer',
		});
		expect(held.acquired).toBe(true);
		try {
			await expect(
				executePlan(run.snapshot, run.plan, {
					apply: true,
					archive: run.archive,
					expect: expectAll(run.plan),
				}),
			).rejects.toThrow(/checkout is in use/u);
		} finally {
			if (held.acquired) await held.release();
		}
		expect(await projectState(run.project)).toEqual(run.before);
	});

	test('a forced failure on the second write of an intake restores the first', async () => {
		const run = await prepared(intake);
		const options = {
			apply: true,
			archive: run.archive,
			expect: expectAll(run.plan),
			io: failingIo(2),
		};
		await expect(executePlan(run.snapshot, run.plan, options)).rejects.toThrow(
			RecordPublishFailure,
		);
		const after = await projectState(run.project);
		for (const [path, hash] of run.before) expect(after.get(path)).toBe(hash);
		expect([...after.keys()].filter((path) => !path.startsWith('reports/')).sort()).toEqual(
			[...run.before.keys()].sort(),
		);
	});

	test('a forced failure on the second and third writes of a fold restores the rest', async () => {
		for (const failAt of [2, 3]) {
			const run = await prepared(fold);
			const options = {
				apply: true,
				archive: run.archive,
				expect: expectAll(run.plan),
				io: failingIo(failAt),
			};
			await expect(executePlan(run.snapshot, run.plan, options)).rejects.toThrow(
				RecordPublishFailure,
			);
			const after = await projectState(run.project);
			for (const [path, hash] of run.before) expect(after.get(path)).toBe(hash);
		}
	});

	test('a failed restore keeps the archive and the stages and names the manual steps', async () => {
		const run = await prepared(intake);
		const io = { ...failingIo(2), restore: () => Promise.reject(new Error('restore refused')) };
		const failure = await executePlan(run.snapshot, run.plan, {
			apply: true,
			archive: run.archive,
			expect: expectAll(run.plan),
			io,
		}).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(RecordRestoreFailure);
		expect((failure as RecordRestoreFailure).steps.join('\n')).toContain(
			'features/trash/feature.json',
		);
		const after = await projectState(run.project);
		expect(after.has(`${run.archive}/manifest.json`)).toBe(true);
		expect(after.has('roadmap.json.records-stage')).toBe(true);
	});

	test('fold and removal keep their archives', async () => {
		for (const make of [
			fold,
			(project: string) =>
				readProjectSnapshot(project).then((s) => planRemove(s, 'pin-notes')),
		]) {
			const run = await prepared(make);
			await executePlan(run.snapshot, run.plan, {
				apply: true,
				archive: run.archive,
				expect: expectAll(run.plan),
			});
			const removed = run.plan.changes.find((change) => change.after === null)?.path ?? '';
			const after = await projectState(run.project);
			expect(after.has(removed)).toBe(false);
			expect(after.get(`${run.archive}/files/${removed}`)).toBe(run.before.get(removed));
			const folders = await readdir(join(run.project, '.aidd', 'features'));
			expect(folders).not.toContain(removed.split('/')[1]);
		}
	});

	test('a change that would break the contract is refused before anything is staged', async () => {
		const project = await recordsProject();
		const snapshot = await readProjectSnapshot(project);
		const plan = planChange(
			snapshot,
			{ feature: 'pin-notes', set: { status: 'finished' } },
			NOW,
		);
		const before = await projectState(project);
		await expect(
			executePlan(snapshot, plan, {
				apply: true,
				archive: 'reports/records/x',
				expect: expectAll(plan),
			}),
		).rejects.toThrow(RecordRefusal);
		expect(await projectState(project)).toEqual(before);
	});
});
