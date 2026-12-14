import type { AiddStore } from 'aidd-shared/metadata/store';

import type { IterationDetails } from '../details.ts';
import type { FeatureCompletionSnapshot, FeatureScopeAudit, RunAccumulator } from './types.ts';

import { buildFeatureBlockingContext } from './blocking-context.ts';
import { parkCompletionsPendingCommit, stampCompletedFeatures } from './completion-persistence.ts';

/** Award what an iteration completed, or park it when the work was never committed. The caller
 * skips this whole step for an iteration the consolidation guard stopped. */
export async function awardIterationCompletions(input: {
	acc: RunAccumulator;
	completionPendingCommit: boolean;
	details: IterationDetails;
	featureScope: FeatureScopeAudit;
	snapshotBefore: FeatureCompletionSnapshot;
	store: AiddStore;
}): Promise<void> {
	const { acc, completionPendingCommit, details, featureScope, snapshotBefore, store } = input;
	if (completionPendingCommit) {
		const parkedAt = new Date().toISOString();
		await parkCompletionsPendingCommit({
			blockingContext: buildFeatureBlockingContext(
				details,
				'completion_pending_commit',
				parkedAt,
			),
			completedFeatures: featureScope.completedFeatures,
			parkedAt,
			snapshotBefore,
			store,
		});
		return;
	}
	for (const featureId of featureScope.completedFeatures) acc.completedFeatures.add(featureId);
	await stampCompletedFeatures(store, featureScope.completedFeatures);
}
