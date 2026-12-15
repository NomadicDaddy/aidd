import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { FileAiddStore } from 'aidd-shared/metadata/store';

import type { FeatureCompletionSnapshot } from '../../cli/src/orchestrator/run/feature-completion-snapshot.ts';
import type { FeatureScopeAudit } from '../../cli/src/orchestrator/run/types.ts';

import { extractIterationDetails } from '../../cli/src/orchestrator/details.ts';
import { awardIterationCompletions } from '../../cli/src/orchestrator/run/iteration-completions.ts';
import { createRunAccumulator } from '../../cli/src/orchestrator/run/run-accumulator.ts';
import { testTempDir } from '../_helpers/temp.ts';

function scope(completed: string[], extra: string[] = []): FeatureScopeAudit {
	return {
		allowedFeatureIds: ['feat-a', 'feat-b'],
		completedFeatures: completed,
		completionMarkerIssue: undefined,
		extraCompletedFeatures: extra,
		invalidFeatureMetadata: [],
		scopeOverrun: false,
		selectedFeatures: ['feat-a'],
		unacceptedCompletedFeatures: completed.filter((id) => id === 'feat-b'),
	};
}

function snapshot(completedBefore: string[] = []): FeatureCompletionSnapshot {
	return {
		completed: new Map(completedBefore.map((id) => [id, true])),
		status: new Map(),
		unreadable: [],
	};
}

// Written straight to disk, the way an agent flips a record: no store write, so no completedAt.
async function storeWith(name: string, ids: string[]): Promise<FileAiddStore> {
	const store = new FileAiddStore(await testTempDir(`run-close-award-${name}`));
	for (const id of ids) {
		const path = join(store.metadataDir, 'features', id, 'feature.json');
		await mkdir(dirname(path), { recursive: true });
		await writeFile(
			path,
			JSON.stringify({
				dependencies: [],
				description: `Feature ${id}.`,
				id,
				passes: true,
				status: 'completed',
				title: id,
			}),
		);
	}
	return store;
}

async function award(input: {
	completedResultFeature: string | undefined;
	featureScope: FeatureScopeAudit;
	snapshotBefore?: FeatureCompletionSnapshot;
	store: FileAiddStore;
}) {
	const acc = createRunAccumulator('run_award', Date.now());
	await awardIterationCompletions({
		acc,
		completedResultFeature: input.completedResultFeature,
		completionPendingCommit: false,
		details: extractIterationDetails([], 0),
		featureScope: input.featureScope,
		snapshotBefore: input.snapshotBefore ?? snapshot(),
		store: input.store,
	});
	return acc;
}

describe('awardIterationCompletions and the run-close stamp', () => {
	// The accepted completion is dated only at the run's close, so a run that later stops leaves
	// no aidd date on it. Before this change it was stamped here, at award time.
	test('leaves the accepted completion undated for the run-close stamp', async () => {
		const store = await storeWith('accepted', ['feat-a']);

		const acc = await award({
			completedResultFeature: 'feat-a',
			featureScope: scope(['feat-a']),
			store,
		});

		expect([...(acc.runClose?.accepted ?? [])]).toEqual(['feat-a']);
		expect(acc.completedFeatures.has('feat-a')).toBe(true);
		expect(await store.readFeature('feat-a')).not.toHaveProperty('completedAt');
	});

	test('never accepts an extra or unaccepted completion, which keep the award-time stamp', async () => {
		const store = await storeWith('others', ['feat-a', 'feat-b', 'feat-x']);

		const acc = await award({
			completedResultFeature: 'feat-a',
			featureScope: scope(['feat-a', 'feat-b', 'feat-x'], ['feat-x']),
			store,
		});

		expect([...(acc.runClose?.accepted ?? [])]).toEqual(['feat-a']);
		expect(typeof (await store.readFeature('feat-b')).completedAt).toBe('string');
		expect(typeof (await store.readFeature('feat-x')).completedAt).toBe('string');
	});

	test('a record already completed when the iteration started is not newly accepted', async () => {
		const store = await storeWith('already', ['feat-a']);

		const acc = await award({
			completedResultFeature: 'feat-a',
			featureScope: scope(['feat-a']),
			snapshotBefore: snapshot(['feat-a']),
			store,
		});

		expect(acc.runClose?.accepted.size ?? 0).toBe(0);
	});

	test('an iteration whose mode result named no feature accepts nothing', async () => {
		const store = await storeWith('unnamed', ['feat-b']);

		const acc = await award({
			completedResultFeature: undefined,
			featureScope: scope(['feat-b']),
			store,
		});

		expect(acc.runClose?.accepted.size ?? 0).toBe(0);
		expect(typeof (await store.readFeature('feat-b')).completedAt).toBe('string');
	});
});
