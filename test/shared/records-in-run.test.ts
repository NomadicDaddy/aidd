import { describe, expect, test } from 'bun:test';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { resolveCheckoutLeaseDir } from '../../shared/src/metadata/checkout-leases.ts';
import { writeClaim } from '../../shared/src/metadata/feature-lease-claims.ts';
import { type ExecuteOptions, executePlan } from '../../shared/src/metadata/records/execute.ts';
import type { IdentityProbe } from '../../shared/src/metadata/records/run-identity.ts';
import { readProjectSnapshot } from '../../shared/src/metadata/records/snapshot.ts';
import { type RecordPlan } from '../../shared/src/metadata/records/types.ts';
import {
	foldPlan,
	leaseOf,
	probeFor,
	RUN_A,
	RUN_B,
	trimPlan,
	writeRun,
} from '../_helpers/in-run-records.ts';
import { expectAll, NOW, projectState, recordsProject } from '../_helpers/records-project.ts';

// records-command-in-aidd-runs, with every part of the proof injected: which run a caller names,
// the lease holders, its ancestry and the hash of the script it started from. The production
// launch path is proven separately, in test/cli/records-in-run-launch.test.ts.

const ARCHIVE = 'reports/records/2026-12-07-x';

async function setup(
	make: (project: string) => Promise<RecordPlan>,
): Promise<{ plan: RecordPlan; project: string }> {
	const project = await recordsProject();
	await writeRun(project, RUN_A);
	return { plan: await make(project), project };
}

/** Apply the plan, pinned to NOW (the time the fixture plans are stamped with) unless not pinned. */
async function apply(
	project: string,
	plan: RecordPlan,
	extra: Partial<ExecuteOptions> = {},
	pinned = true,
): Promise<void> {
	await executePlan(await readProjectSnapshot(project), plan, {
		apply: true,
		archive: ARCHIVE,
		expect: expectAll(plan),
		...(pinned ? { at: NOW } : {}),
		...extra,
	});
}

/** The message the apply gives with no caller proof at all, as it always has. */
async function ordinaryRefusal(project: string, plan: RecordPlan): Promise<string> {
	try {
		await apply(project, plan, {}, false);
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error('expected the ordinary apply to refuse');
}

const fold = (project: string): Promise<RecordPlan> => foldPlan(project, ARCHIVE);

describe('aidd records inside a proven consolidation run', () => {
	test('the run folds from inside itself, and its own record and lease stay as they were', async () => {
		const { plan, project } = await setup(fold);
		await apply(project, plan, { caller: probeFor(RUN_A.runId, RUN_A) });
		const features = await readdir(join(project, '.aidd', 'features'));
		expect(features).not.toContain('remediation-20261201-say-what-failed');
		expect(await readdir(join(project, '.aidd', 'active-runs'))).toEqual([
			`${RUN_A.runId}.json`,
		]);
	});

	test('a pinned change that rewrites only one record notes is the trim, and applies', async () => {
		const { plan, project } = await setup((dir) => trimPlan(dir));
		await apply(project, plan, { caller: probeFor(RUN_A.runId, RUN_A) });
		const state = await projectState(project);
		expect(state.get('features/notes-grid/feature.json')).not.toBe(
			(await projectState(await recordsProject())).get('features/notes-grid/feature.json'),
		);
	});
});

describe('every unproven caller gets the ordinary refusal, byte for byte', () => {
	const cases: [string, (project: string) => Promise<IdentityProbe>, boolean?][] = [
		['an env id naming no run', () => Promise.resolve(probeFor('run_missing', RUN_A))],
		[
			'AIDD_EXT_RUN_ID naming the real run, every other part of the proof in place',
			() => Promise.resolve(probeFor(RUN_A.runId, RUN_A, { envName: 'AIDD_EXT_RUN_ID' })),
		],
		[
			'an env id naming a real, live other run that is not an ancestor',
			async (project) => {
				await writeRun(project, RUN_B);
				return probeFor(RUN_B.runId, RUN_A, { holders: [leaseOf(RUN_A), leaseOf(RUN_B)] });
			},
		],
		[
			'an ancestor with the right pid but another start identity',
			() => Promise.resolve(probeFor(RUN_A.runId, { ...RUN_A, startId: 'proc:999' })),
		],
		[
			'a lease held under the run id by another pid',
			() =>
				Promise.resolve(
					probeFor(RUN_A.runId, RUN_A, { holders: [{ ...leaseOf(RUN_A), pid: 4 }] }),
				),
		],
		[
			'no lease held by the run',
			() => Promise.resolve(probeFor(RUN_A.runId, RUN_A, { holders: [] })),
		],
		[
			'a script other than the staged bundle',
			() => Promise.resolve(probeFor(RUN_A.runId, RUN_A, { entrySha256: 'c'.repeat(64) })),
		],
		['an unpinned notes change', () => Promise.resolve(probeFor(RUN_A.runId, RUN_A)), false],
	];
	for (const [name, caller, pinned] of cases) {
		test(name, async () => {
			const { plan, project } = await setup((dir) => trimPlan(dir));
			const probe = await caller(project);
			const expected = await ordinaryRefusal(project, plan);
			const before = await projectState(project);
			await expect(apply(project, plan, { caller: probe }, pinned ?? true)).rejects.toThrow(
				expected,
			);
			expect(await projectState(project)).toEqual(before);
		});
	}

	test('a run of another skill is not the consolidation run', async () => {
		const project = await recordsProject();
		await writeRun(project, RUN_A, { driverId: 'feature-review' });
		const plan = await trimPlan(project);
		const expected = await ordinaryRefusal(project, plan);
		await expect(
			apply(project, plan, { caller: probeFor(RUN_A.runId, RUN_A) }),
		).rejects.toThrow(expected);
	});

	test('a pinned change that edits more than notes is not a trim', async () => {
		const { plan, project } = await setup((dir) => trimPlan(dir, { priority: 9 }));
		const expected = await ordinaryRefusal(project, plan);
		await expect(
			apply(project, plan, { caller: probeFor(RUN_A.runId, RUN_A) }),
		).rejects.toThrow(expected);
	});

	const notTrims: [string, Record<string, unknown>][] = [
		[
			'a trim that sets updatedAt to a time other than --at',
			{ updatedAt: '2026-12-05T00:00:00.000Z' },
		],
		['a change that makes notes a string', { notes: 'Trimmed.' }],
		['a change that puts a non-string in notes', { notes: ['Trimmed.', 7] }],
	];
	for (const [name, set] of notTrims) {
		test(`${name} is refused, and the record and archive are untouched`, async () => {
			const { plan, project } = await setup((dir) => trimPlan(dir, set));
			const expected = await ordinaryRefusal(project, plan);
			const before = await projectState(project);
			await expect(
				apply(project, plan, { caller: probeFor(RUN_A.runId, RUN_A) }),
			).rejects.toThrow(expected);
			expect(await projectState(project)).toEqual(before);
		});
	}

	test('a trim that sets updatedAt to the --at time itself applies', async () => {
		const { plan, project } = await setup((dir) =>
			trimPlan(dir, { updatedAt: NOW.toISOString() }),
		);
		const before = await projectState(project);
		await apply(project, plan, { caller: probeFor(RUN_A.runId, RUN_A) });
		expect(await projectState(project)).not.toEqual(before);
	});
});

describe('the proof is checked again under the claim and before publish', () => {
	test('a second run already active refuses, naming it', async () => {
		const { plan, project } = await setup(fold);
		await writeRun(project, RUN_B);
		await expect(
			apply(project, plan, { caller: probeFor(RUN_A.runId, RUN_A) }),
		).rejects.toThrow(`an aidd run is active in this project: ${RUN_B.runId}`);
	});

	test('a run appearing after staging stops the publish, and nothing is written', async () => {
		const { plan, project } = await setup(fold);
		const before = await projectState(project);
		await expect(
			apply(project, plan, {
				beforePublish: () => writeRun(project, RUN_B),
				caller: probeFor(RUN_A.runId, RUN_A),
			}),
		).rejects.toThrow(`an aidd run is active in this project: ${RUN_B.runId}`);
		// Only the late run's own record is new: no record, roadmap or archive was written.
		const after = Object.fromEntries(await projectState(project));
		delete after[`active-runs/${RUN_B.runId}.json`];
		expect(after).toEqual(Object.fromEntries(before));
	});
});

describe('the apply claim', () => {
	const claimDir = async (project: string): Promise<string> => {
		const dir = `${await resolveCheckoutLeaseDir(project)}-records-apply`;
		await mkdir(dir, { recursive: true });
		return dir;
	};

	test('a live claim refuses; the apply releases its own claim on success and failure', async () => {
		const { plan, project } = await setup(fold);
		const dir = await claimDir(project);
		const live = {
			acquiredAt: '',
			featureId: 'records-apply',
			pid: process.ppid,
			runId: 'records-live',
		};
		const name = await writeClaim(dir, live);
		await expect(
			apply(project, plan, { caller: probeFor(RUN_A.runId, RUN_A) }),
		).rejects.toThrow(
			'another records apply is in progress in this run (held by records-live)',
		);
		expect(await readdir(dir)).toEqual([name]);
	});

	test('a dead holder claim is removed by name, and the apply goes ahead', async () => {
		const { plan, project } = await setup(fold);
		const dir = await claimDir(project);
		const gone = Bun.spawn(['bun', '--version'], { stdout: 'ignore' });
		await gone.exited;
		await writeClaim(dir, {
			acquiredAt: '',
			featureId: 'records-apply',
			pid: gone.pid,
			runId: 'records-dead',
		});
		await apply(project, plan, { caller: probeFor(RUN_A.runId, RUN_A) });
		expect(await readdir(dir)).toEqual([]);
	});

	test('two applies started together: exactly one publishes', async () => {
		const { plan, project } = await setup(fold);
		const caller = probeFor(RUN_A.runId, RUN_A);
		const snapshot = await readProjectSnapshot(project);
		const one = (archive: string): Promise<unknown> =>
			executePlan(snapshot, plan, {
				apply: true,
				archive,
				at: NOW,
				caller,
				expect: expectAll(plan),
			});
		const results = await Promise.allSettled([one(`${ARCHIVE}-1`), one(`${ARCHIVE}-2`)]);
		expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
		expect(await readdir(await claimDir(project))).toEqual([]);
	});
});
