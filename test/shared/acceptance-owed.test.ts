import { describe, expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Feature } from '../../shared/src/metadata/features.ts';

import { stampCompletedFeatures } from '../../cli/src/orchestrator/run/completion-persistence.ts';
import { isRemovableFeatureStatus } from '../../shared/src/contracts/finding-dispositions.ts';
import {
	awaitingAcceptanceInstead,
	selectFeatureCandidates,
	summarizeFeatures,
} from '../../shared/src/metadata/features.ts';
import { planChange, planClose } from '../../shared/src/metadata/records/plan-change.ts';
import { readProjectSnapshot } from '../../shared/src/metadata/records/snapshot.ts';
import { FileAiddStore } from '../../shared/src/metadata/store.ts';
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

async function awaitingStore(): Promise<{ project: string; store: FileAiddStore }> {
	const project = await recordsProject();
	const store = new FileAiddStore(project);
	const pin = await store.readFeature('pin-notes');
	await store.writeFeature({ ...pin, acceptanceContext: CONTEXT, status: 'awaiting_acceptance' });
	return { project, store };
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

	test('a run that finds such a record completed writes it back awaiting acceptance', async () => {
		const { project, store } = await awaitingStore();
		const path = join(project, '.aidd', 'features', 'pin-notes', 'feature.json');
		const onDisk = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
		// The agent edits feature.json itself; the run only sees the result.
		await writeFile(path, JSON.stringify({ ...onDisk, passes: true, status: 'completed' }));
		await stampCompletedFeatures(store, ['pin-notes'], NOW.toISOString());
		const after = await store.readFeature('pin-notes');
		expect(after).toMatchObject({
			acceptanceContext: CONTEXT,
			passes: false,
			status: 'awaiting_acceptance',
		});
		expect(after.completedAt).toBeUndefined();
		const accepted = { ...after, acceptance: { at: 'x', by: 'Phillip', evidence: '#1' } };
		expect(awaitingAcceptanceInstead({ ...accepted, status: 'completed' })).toBeUndefined();
	});

	test('a blocked finding can be dismissed; work awaiting acceptance cannot', () => {
		expect(isRemovableFeatureStatus('blocked')).toBe(true);
		expect(isRemovableFeatureStatus('awaiting_acceptance')).toBe(false);
	});
});
