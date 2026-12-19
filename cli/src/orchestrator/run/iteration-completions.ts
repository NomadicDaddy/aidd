import type { AiddStore } from 'aidd-shared/metadata/store';

import type { IterationDetails } from '../details.ts';
import type { FeatureCompletionSnapshot } from './feature-completion-snapshot.ts';
import type { FeatureScopeAudit, RunAccumulator } from './types.ts';

import { buildFeatureBlockingContext } from './blocking-context.ts';
import {
	parkCompletionsPendingCommit,
	returnOwedAcceptance,
	stampCompletedFeatures,
} from './completion-persistence.ts';
import { runCloseEvidence } from './run-close-evidence.ts';

/** The completion aidd accepted this iteration: the one the mode result named, taken by the scope
 * audit as in scope, and not already completed when the iteration started. */
function acceptedCompletion(input: {
	completedResultFeature: string | undefined;
	featureScope: FeatureScopeAudit;
	snapshotBefore: FeatureCompletionSnapshot;
}): string | undefined {
	const { completedResultFeature: featureId, featureScope, snapshotBefore } = input;
	if (featureId === undefined) return undefined;
	if (!featureScope.completedFeatures.includes(featureId)) return undefined;
	if (featureScope.extraCompletedFeatures.includes(featureId)) return undefined;
	if (snapshotBefore.completed.get(featureId) === true) return undefined;
	return featureId;
}

/** Award what an iteration completed, or park it when the work was never committed, and return
 * the scope audit with owed-acceptance completions removed, which the iteration artifact records
 * (Roger #108216). The caller skips this whole step for an iteration the consolidation guard
 * stopped. The accepted completion is left undated here: the run-close stamp dates it once the
 * run's outcome is known, so a run that later stops, fails or parks never leaves aidd's date on it
 * (run-close-stamp.ts). */
export async function awardIterationCompletions(input: {
	acc: RunAccumulator;
	completedResultFeature: string | undefined;
	completionPendingCommit: boolean;
	details: IterationDetails;
	featureScope: FeatureScopeAudit;
	snapshotBefore: FeatureCompletionSnapshot;
	store: AiddStore;
}): Promise<FeatureScopeAudit> {
	const { acc, completionPendingCommit, details, featureScope, snapshotBefore, store } = input;
	// A claimed completion that still owes its acceptance goes back to awaiting it first, so nothing
	// below credits it, parks it as a red gate's, or lets it return another record's gate park.
	const owed = await returnOwedAcceptance(store, featureScope.completedFeatures);
	const completed = featureScope.completedFeatures.filter((featureId) => !owed.has(featureId));
	const awarded = { ...featureScope, completedFeatures: completed };
	if (completionPendingCommit) {
		const parkedAt = new Date().toISOString();
		await parkCompletionsPendingCommit({
			blockingContext: buildFeatureBlockingContext(
				details,
				'completion_pending_commit',
				parkedAt,
			),
			completedFeatures: completed,
			parkedAt,
			snapshotBefore,
			store,
		});
		return awarded;
	}
	for (const featureId of completed) acc.completedFeatures.add(featureId);
	const accepted = acceptedCompletion(input);
	if (accepted !== undefined && !owed.has(accepted)) runCloseEvidence(acc).accepted.add(accepted);
	await stampCompletedFeatures(
		store,
		completed.filter((featureId) => featureId !== accepted),
	);
	return awarded;
}
