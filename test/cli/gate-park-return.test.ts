import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { Feature, GateBlockingContext } from 'aidd-shared/metadata/features';

import { FileAiddStore } from 'aidd-shared/metadata/store';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { parkBlockedVerificationFeature } from '../../cli/src/modes/coding/verification.ts';
import { parkCompletionsPendingCommit } from '../../cli/src/orchestrator/run/completion-persistence.ts';
import { returnGateParkedRecords } from '../../cli/src/orchestrator/run/gate-park-return.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// A completion a red gate kept from committing was parked and nothing returned it once the gate was
// green again. A run park is now `blocked` with its kind; one with no kind is a record parked before
// that, still `waiting_approval`, and a person moves it (parked-records-wait-on-a-named-condition, Phillip #11009).

let dir = '';
let store: FileAiddStore;

beforeEach(async () => {
	dir = await testTempDir('gate-park-return-');
	await mkdir(join(dir, '.aidd', 'features'), { recursive: true });
	store = new FileAiddStore(dir);
});

afterEach(async () => {
	await removeTempTree(dir);
});

function parked(id: string, context?: Partial<GateBlockingContext>): Feature {
	const blockingContext: GateBlockingContext | undefined =
		context === undefined
			? undefined
			: {
					commands: ['bun run smoke:qc'],
					outputExcerpt: 'lint failed',
					parkedAt: '2026-11-01T00:00:00.000Z',
					reason: 'completion_pending_commit',
					...context,
					...(context.kind === undefined ? {} : { waitsOn: 'whatever clears it' }),
				};
	return {
		description: id,
		id,
		notes: ['earlier note'],
		passes: false,
		status: blockingContext?.kind === undefined ? 'waiting_approval' : 'blocked',
		title: id,
		...(blockingContext ? { blockingContext } : {}),
	};
}

async function seed(): Promise<void> {
	await store.writeFeature(parked('gate-parked', { kind: 'failed-gate' }));
	await store.writeFeature(
		parked('verification-parked', {
			kind: 'blocked-verification',
			reason: 'verification_blocked_claimed_complete',
		}),
	);
	await store.writeFeature(parked('no-kind-parked', {}));
	await store.writeFeature(parked('born-waiting'));
}

// The run started after every seeded park (2026-11-01), completed a feature of its own and committed.
const green = {
	commitsCreated: [{ hash: 'own' }] as readonly unknown[],
	completedFeatures: new Set(['own-feature']) as ReadonlySet<string>,
	runId: 'run_1',
	runStartedAt: '2026-11-13T10:00:00.000Z',
};

describe('a green, committed coding run returns records a red gate alone parked', () => {
	test('the failed-gate park returns to backlog with a note; every other park stays', async () => {
		await seed();
		const returned = await returnGateParkedRecords(
			{ store },
			{ mode: 'coding' },
			green,
			orchestratorExitCodes.success,
			[],
		);
		expect(returned).toEqual(['gate-parked']);
		const back = await store.readFeature('gate-parked');
		expect(back.status).toBe('backlog');
		expect(back.passes).toBe(false);
		expect(back.blockingContext).toBeUndefined();
		const notes = back['notes'] as string[];
		expect(notes[0]).toBe('earlier note');
		expect(notes[1]).toContain('returned to backlog by run run_1');
		expect(notes[1]).toContain(
			'parked because bun run smoke:qc kept its completion from committing',
		);
		expect((await store.readFeature('verification-parked')).status).toBe('blocked');
		for (const id of ['no-kind-parked', 'born-waiting']) {
			expect((await store.readFeature(id)).status).toBe('waiting_approval');
		}
	});

	// Roger #108117: a run park made before `blocked` existed is `waiting_approval` with its kind,
	// until its project's one-time move. A typed failed-gate one still returns by itself; other kinds
	// stay.
	test('a legacy waiting_approval park with the failed-gate kind returns too', async () => {
		const legacy = (feature: Feature): Feature => {
			const { waitsOn: _waitsOn, ...context } = feature.blockingContext ?? {};
			return {
				...feature,
				blockingContext: context as GateBlockingContext,
				status: 'waiting_approval',
			};
		};
		await store.writeFeature(legacy(parked('legacy-gate', { kind: 'failed-gate' })));
		await store.writeFeature(
			legacy(parked('legacy-verification', { kind: 'blocked-verification' })),
		);
		const returned = await returnGateParkedRecords(
			{ store },
			{ mode: 'coding' },
			green,
			orchestratorExitCodes.success,
			[],
		);
		expect(returned).toEqual(['legacy-gate']);
		const back = await store.readFeature('legacy-gate');
		expect(back.status).toBe('backlog');
		expect(back.blockingContext).toBeUndefined();
		expect((await store.readFeature('legacy-verification')).status).toBe('waiting_approval');
	});

	// Morticia #47608: a record parked during this run has had no later green, committed run.
	test('a record parked during this run stays parked; a park with no failing command says so', async () => {
		await store.writeFeature(
			parked('parked-this-run', {
				kind: 'failed-gate',
				parkedAt: '2026-11-13T11:00:00.000Z',
			}),
		);
		await store.writeFeature(parked('never-committed', { commands: [], kind: 'failed-gate' }));
		const returned = await returnGateParkedRecords(
			{ store },
			{ mode: 'coding' },
			green,
			orchestratorExitCodes.success,
			[],
		);
		expect(returned).toEqual(['never-committed']);
		expect((await store.readFeature('parked-this-run')).status).toBe('blocked');
		const notes = (await store.readFeature('never-committed'))['notes'] as string[];
		expect(notes[1]).toContain('parked because its completion was never committed');
	});

	test('a red, uncommitted or non-coding run returns nothing', async () => {
		await seed();
		// Roger #47609: a run whose only commits are another session's completed nothing itself, so
		// it carries no completed feature and returns nothing.
		const concurrentOnly = { ...green, completedFeatures: new Set<string>() };
		// Morticia #47656: a completion the commit gate let through with no commit at all.
		const completedWithoutCommit = { ...green, commitsCreated: [] };
		const cases: [string, number, typeof green, string[]][] = [
			['coding', orchestratorExitCodes.generalError, green, []],
			['coding', orchestratorExitCodes.success, concurrentOnly, []],
			['coding', orchestratorExitCodes.success, completedWithoutCommit, []],
			['coding', orchestratorExitCodes.success, green, ['src/app.ts']],
			['audit', orchestratorExitCodes.success, green, []],
		];
		for (const [mode, exitCode, acc, residual] of cases) {
			expect(
				await returnGateParkedRecords({ store }, { mode }, acc, exitCode, residual),
			).toEqual([]);
		}
		expect((await store.readFeature('gate-parked')).status).toBe('blocked');
	});
});

describe('each park site records its kind', () => {
	test('a completion the commit gate kept out is tagged failed-gate, a blocked verification blocked-verification', async () => {
		const completed = { ...parked('finished'), passes: true, status: 'completed' };
		await store.writeFeature(completed);
		await store.writeFeature({ ...parked('unverified'), status: 'in_progress' });
		await parkCompletionsPendingCommit({
			blockingContext: {
				commands: ['bun run smoke:qc'],
				outputExcerpt: '',
				parkedAt: '2026-11-13T00:00:00.000Z',
				reason: 'completion_pending_commit',
			},
			completedFeatures: ['finished'],
			parkedAt: '2026-11-13T00:00:00.000Z',
			snapshotBefore: { completed: new Map(), status: new Map(), unreadable: [] },
			store,
		});
		await parkBlockedVerificationFeature(store, 'unverified', {
			excerpt: 'could not verify',
			phrase: 'could not verify',
		});
		expect(await store.readFeature('finished')).toMatchObject({
			blockingContext: {
				kind: 'failed-gate',
				waitsOn: expect.stringContaining('returns to backlog'),
			},
			status: 'blocked',
		});
		expect((await store.readFeature('finished')).blockingContext?.kind).toBe('failed-gate');
		expect((await store.readFeature('unverified')).blockingContext?.kind).toBe(
			'blocked-verification',
		);
	});
});
