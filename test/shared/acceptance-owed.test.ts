import { describe, expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Feature } from '../../shared/src/metadata/features.ts';

import { extractIterationDetails } from '../../cli/src/orchestrator/details.ts';
import { returnGateParkedRecords } from '../../cli/src/orchestrator/run/gate-park-return.ts';
import { awardIterationCompletions } from '../../cli/src/orchestrator/run/iteration-completions.ts';
import { createRunAccumulator } from '../../cli/src/orchestrator/run/run-accumulator.ts';
import { isRemovableFeatureStatus } from '../../shared/src/contracts/finding-dispositions.ts';
import { selectFeatureCandidates, summarizeFeatures } from '../../shared/src/metadata/features.ts';
import { planChange, planClose } from '../../shared/src/metadata/records/plan-change.ts';
import { readProjectSnapshot } from '../../shared/src/metadata/records/snapshot.ts';
import { FileAiddStore } from '../../shared/src/metadata/store.ts';
import { orchestratorExitCodes } from '../../shared/src/orchestrator/result.ts';
import { NOW, recordsProject } from '../_helpers/records-project.ts';

// Roger #108117 and Morticia #108115: a record that waits for acceptance keeps its
// acceptanceContext through every later change, so no write, in one step or two, completes it
// without the acceptance; no run selects it; and a run's completion of it waits for acceptance
// again instead of failing the run.

const CONTEXT = {
	acceptor: 'Phillip',
	commits: ['e7d331e'],
	gate: 'smoke:qc:fast 8/8',
	owed: 'native acceptance in the Codex CLI',
};
const DROPPED = /acceptanceContext stays with the record/u;
const GATE_PARK = {
	commands: ['bun run smoke:qc'],
	outputExcerpt: 'lint failed',
	parkedAt: '2026-11-01T00:00:00.000Z',
	reason: 'completion_pending_commit',
};

async function awaitingStore(): Promise<{ project: string; store: FileAiddStore }> {
	const project = await recordsProject();
	const store = new FileAiddStore(project);
	const pin = await store.readFeature('pin-notes');
	await store.writeFeature({ ...pin, acceptanceContext: CONTEXT, status: 'awaiting_acceptance' });
	return { project, store };
}

// One iteration where the agent marks pin-notes completed on disk, awarded on the run's own
// accumulator, then the run-end gate-park return reading that same tally.
async function awardOnce(owesAcceptance: boolean) {
	const project = await recordsProject();
	const store = new FileAiddStore(project);
	const pin = await store.readFeature('pin-notes');
	if (owesAcceptance) {
		await store.writeFeature({
			...pin,
			acceptanceContext: CONTEXT,
			status: 'awaiting_acceptance',
		});
	}
	await store.writeFeature({
		blockingContext: { ...GATE_PARK, kind: 'failed-gate', waitsOn: 'a green run' },
		dependencies: [],
		description: 'Parked by a red gate.',
		id: 'gate-parked',
		passes: false,
		status: 'blocked',
		title: 'gate-parked',
	});
	const path = join(project, '.aidd', 'features', 'pin-notes', 'feature.json');
	const onDisk = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
	await writeFile(path, JSON.stringify({ ...onDisk, passes: true, status: 'completed' }));
	const acc = createRunAccumulator('run_owed', NOW.getTime());
	const completed = ['pin-notes'];
	await awardIterationCompletions({
		acc,
		completedResultFeature: 'pin-notes',
		completionPendingCommit: false,
		details: extractIterationDetails([], 0),
		featureScope: {
			allowedFeatureIds: completed,
			completedFeatures: completed,
			completionMarkerIssue: undefined,
			extraCompletedFeatures: [],
			invalidFeatureMetadata: [],
			scopeOverrun: false,
			selectedFeatures: completed,
			unacceptedCompletedFeatures: [],
		},
		snapshotBefore: { completed: new Map(), status: new Map(), unreadable: [] },
		store,
	});
	const returned = await returnGateParkedRecords(
		{ store },
		{ mode: 'coding' },
		{ ...acc, commitsCreated: [{ hash: 'own' }] },
		orchestratorExitCodes.success,
		[],
	);
	return {
		acc,
		gatePark: await store.readFeature('gate-parked'),
		record: await store.readFeature('pin-notes'),
		returned,
	};
}

function withoutContext(feature: Feature): Feature {
	const { acceptanceContext: _context, ...rest } = feature;
	return rest;
}

describe('a record keeps the acceptance it waits for', () => {
	test('the store refuses dropping the context, directly or across two writes', async () => {
		const { store } = await awaitingStore();
		const waiting = await store.readFeature('pin-notes');
		const bare = withoutContext(waiting);
		await expect(
			store.writeFeature({ ...bare, passes: true, status: 'completed' }),
		).rejects.toThrow(DROPPED);
		await expect(store.writeFeature({ ...bare, status: 'backlog' })).rejects.toThrow(DROPPED);
		await store.writeFeature({ ...waiting, status: 'backlog' });
		expect(await store.readFeature('pin-notes')).toMatchObject({
			acceptanceContext: CONTEXT,
			status: 'backlog',
		});
	});

	test('records change refuses dropping the context, by unset, by patch, or before completing', async () => {
		const { project } = await awaitingStore();
		const snapshot = await readProjectSnapshot(project);
		const feature = 'pin-notes';
		const unset = ['acceptanceContext'];
		const direct = { feature, set: { passes: true, status: 'completed' }, unset };
		expect(() => planChange(snapshot, direct, NOW)).toThrow(DROPPED);
		expect(() =>
			planChange(snapshot, { feature, set: { status: 'backlog' }, unset }, NOW),
		).toThrow(DROPPED);
		const patch = { feature, patch: { acceptanceContext: null } };
		expect(() => planChange(snapshot, patch, NOW)).toThrow(DROPPED);
		expect(() => planClose(snapshot, { commit: 'e7d331e', feature }, NOW)).toThrow(
			/waits for acceptance/u,
		);
	});

	test('no run selects a record sent back for rework that still owes its acceptance', () => {
		const features = [
			{ id: 'open', passes: false, status: 'backlog' },
			{ acceptanceContext: CONTEXT, id: 'rework', passes: false, status: 'backlog' },
		] as Feature[];
		expect(selectFeatureCandidates(features).map((feature) => feature.id)).toEqual(['open']);
		expect(summarizeFeatures(features)).toMatchObject({ failing: 1, open: 2 });
	});

	// Roger #108168, Morticia #108171: the run's tally decides what it reports and which gate parks
	// return, so an owed record must leave it before the award. The control is the same run with the
	// record owing nothing: it is credited and does return the gate park.
	test('a run that finds such a record completed credits nothing and returns no gate park', async () => {
		const owed = await awardOnce(true);
		expect(owed.record).toMatchObject({
			acceptanceContext: CONTEXT,
			passes: false,
			status: 'awaiting_acceptance',
		});
		expect(owed.record.completedAt).toBeUndefined();
		expect([...owed.acc.completedFeatures]).toEqual([]);
		expect([...(owed.acc.runClose?.accepted ?? [])]).toEqual([]);
		expect(owed.returned).toEqual([]);
		expect(owed.gatePark.status).toBe('blocked');

		const control = await awardOnce(false);
		expect([...control.acc.completedFeatures]).toEqual(['pin-notes']);
		expect([...(control.acc.runClose?.accepted ?? [])]).toEqual(['pin-notes']);
		expect(control.returned).toEqual(['gate-parked']);
	});

	test('a blocked finding can be dismissed; work awaiting acceptance cannot', () => {
		expect(isRemovableFeatureStatus('blocked')).toBe(true);
		expect(isRemovableFeatureStatus('awaiting_acceptance')).toBe(false);
	});
});
