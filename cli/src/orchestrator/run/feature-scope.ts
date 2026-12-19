import type { AgentEvent } from 'aidd-shared/backends/types';
import type { AiddStore, FeatureReadFailure } from 'aidd-shared/metadata/store';
import type { SelectedWork } from 'aidd-shared/modes/types';

import { isFeatureParked } from 'aidd-shared/metadata/features';
import { readFeatureIfPresent } from 'aidd-shared/metadata/store/read-optional';
import { extractStructuredResult } from 'aidd-shared/orchestrator/result';

import type { FeatureCompletionSnapshot } from './feature-completion-snapshot.ts';
import type { FeatureScopeAudit } from './types.ts';

import { uniqueOrdered } from '../triumvirate/planning-recovery.ts';
import { captureScenarioCatalog } from './scenario-catalog-guard.ts';

export interface FeatureClaim {
	/** The selected feature's id, recorded for attribution even when the claim did not stick. */
	featureId: string | undefined;
	/** The record was gone by the time the claim ran — a concurrent run consolidated or pruned it
	 * between selection and here. There is nothing left to implement, so the caller must reselect
	 * rather than dispatch an agent at a feature directory that no longer exists. */
	vanished: boolean;
}

export async function claimSelectedFeatureForIteration(
	store: AiddStore,
	work: SelectedWork,
): Promise<FeatureClaim> {
	if (work.kind !== 'feature') return { featureId: undefined, vanished: false };
	const feature = await readFeatureIfPresent(store, work.id);
	// Deleted between selection and claim by a concurrent run (a consolidation directive, an
	// operator prune). Report it rather than throwing — aborting the run over someone else's edit
	// is too harsh — but do not let the iteration proceed either: its spec, notes, and directory
	// are gone, so the agent would be told to implement a feature that no longer exists.
	if (feature === undefined) return { featureId: work.id, vanished: true };
	if (feature.status === 'completed' && feature.passes === true)
		return { featureId: work.id, vanished: false };
	if (feature.status === 'in_progress') return { featureId: work.id, vanished: false };
	// A parked feature is waiting on a human decision, so claiming it must never silently un-park it
	// — that would erase the decision and orphan the blockingContext the queue renders. Selection
	// already filters every parked status (selectNextFeature), so this is unreachable today; it is here
	// so a future selection change cannot quietly turn a park back into open work.
	if (isFeatureParked(feature)) return { featureId: work.id, vanished: false };
	// Deferred is the owner's decision, and selection filters it the same way. Claiming one must
	// not turn it back into open work either.
	if (feature.status === 'deferred') return { featureId: work.id, vanished: false };
	await store.writeFeature({
		...feature,
		passes: false,
		status: 'in_progress',
		updatedAt: new Date().toISOString(),
	});
	return { featureId: work.id, vanished: false };
}

export async function captureFeatureCompletionSnapshot(
	store: AiddStore,
): Promise<FeatureCompletionSnapshot> {
	const completed = new Map<string, boolean>();
	const status = new Map<string, string | undefined>();
	const features = await store.listFeatures({ includeAudit: true });
	for (const feature of features) {
		const directory = feature.directory ?? feature.id;
		completed.set(directory, feature.status === 'completed' && feature.passes === true);
		status.set(directory, feature.status);
	}
	return {
		completed,
		scenarioCatalog: await captureScenarioCatalog(store.projectDir),
		status,
		unreadable: await store.listFeatureReadFailures(),
	};
}

export interface FeatureScopeOptions {
	/** The feature the mode's result says this iteration completed. */
	allowedCompletedFeature?: string | undefined;
	/** A read-only run changes nothing, so a feature completed while it ran is someone else's.
	 * The same exclusion applies to any work that cannot own a completion — an audit inspects and
	 * reports and never completes a feature, so observing a canonical completion inside its window
	 * must not credit the run, stamp the record, or park it. The audit's own findings and reports
	 * persist through the mode result regardless. */
	readOnly?: boolean;
}

export async function auditFeatureScope(
	store: AiddStore,
	work: SelectedWork,
	before: FeatureCompletionSnapshot,
	{ allowedCompletedFeature, readOnly = false }: FeatureScopeOptions = {},
): Promise<FeatureScopeAudit> {
	const allowedFeatureIds = allowedFeatureIdsForWork(work);
	const allowedFeatureIdSet = new Set(allowedFeatureIds);
	const after = await captureFeatureCompletionSnapshot(store);
	// A record that was unreadable when the iteration started is not evidence of anything: it was
	// missing from `before` because it would not parse, not because the feature was incomplete.
	// Repairing it therefore looks identical to completing it, and a run was once killed for
	// "completing" a feature that had been finished four days earlier and corrupted since.
	const unreadableBefore = new Set(before.unreadable.map((failure) => failure.directory));
	const completed = readOnly
		? []
		: [...after.completed.entries()]
				.filter(
					([featureId, isComplete]) =>
						isComplete &&
						before.completed.get(featureId) !== true &&
						!unreadableBefore.has(featureId),
				)
				.map(([featureId]) => featureId);
	if (
		!readOnly &&
		allowedCompletedFeature !== undefined &&
		!completed.includes(allowedCompletedFeature)
	) {
		completed.push(allowedCompletedFeature);
	}
	const completedAllowedFeatures = completed.filter((featureId) =>
		allowedFeatureIdSet.has(featureId),
	);
	const selected =
		work.kind === 'feature'
			? uniqueOrdered([
					...(allowedCompletedFeature !== undefined ? [allowedCompletedFeature] : []),
					...completedAllowedFeatures,
				])
			: [];
	const extraCompletedFeatures =
		work.kind === 'feature'
			? completed.filter((featureId) => !allowedFeatureIdSet.has(featureId))
			: [];
	const unacceptedCompletedFeatures =
		work.kind === 'feature'
			? completedAllowedFeatures.filter((featureId) => featureId !== allowedCompletedFeature)
			: [];
	return {
		allowedFeatureIds,
		completedFeatures: uniqueOrdered(completed),
		completionMarkerIssue:
			unacceptedCompletedFeatures.length > 0
				? 'completion_marker_missing_or_unaccepted'
				: undefined,
		extraCompletedFeatures: uniqueOrdered(extraCompletedFeatures),
		invalidFeatureMetadata: after.unreadable,
		scopeOverrun: extraCompletedFeatures.length > 0,
		selectedFeatures: selected,
		unacceptedCompletedFeatures: uniqueOrdered(unacceptedCompletedFeatures),
	};
}

/** Name the unreadable records in the iteration summary. Without this the only trace of a
 * corrupted feature.json is its absence from a count, which reads as "nothing to do here". */
export function appendInvalidFeatureMetadata(
	summary: string,
	failures: readonly FeatureReadFailure[],
): string {
	if (failures.length === 0) return summary;
	const directories = failures.map((failure) => failure.directory).join(', ');
	return `${summary}; invalid_feature_metadata: unreadable feature.json for ${directories} (invisible to aidd until repaired)`;
}

export function allowedFeatureIdsForWork(work: SelectedWork): string[] {
	return work.kind === 'feature' ? [work.id] : [];
}

export async function acceptedCompletedFeatureFromEvents(
	store: AiddStore,
	events: AgentEvent[],
	work: SelectedWork,
): Promise<string | undefined> {
	const structuredResult = extractStructuredResult(events);
	const featureId =
		typeof structuredResult?.featureId === 'string' ? structuredResult.featureId : undefined;
	if (
		featureId === undefined ||
		structuredResult?.status !== 'completed' ||
		structuredResult?.passes !== true
	) {
		return undefined;
	}
	if (!new Set(allowedFeatureIdsForWork(work)).has(featureId)) return undefined;
	try {
		const feature = await store.readFeature(featureId);
		return feature.status === 'completed' && feature.passes === true ? featureId : undefined;
	} catch {
		return undefined;
	}
}

export function featureRecoveryTarget(work: SelectedWork): string | undefined {
	return work.kind === 'feature' ? work.id : undefined;
}
