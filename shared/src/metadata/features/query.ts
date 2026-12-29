import type {
	Feature,
	FeatureQuery,
	FeatureSelectionOptions,
	FeatureStats,
	FeatureStatusType,
} from './types.ts';

import { indexFeaturesByRef } from './indexByRef.ts';
import { isFeatureParked } from './statuses.ts';

export function featureMatchesQuery(feature: Feature, query: FeatureQuery = {}): boolean {
	const directory = feature.directory ?? feature.id;
	if (!query.includeAudit && isAuditFinding(feature)) return false;
	if (query.auditOnly && !isSweepAuditFinding(feature)) return false;
	if (query.featureDirectory && directory !== query.featureDirectory) return false;
	if (
		query.milestoneFeatureDirectories &&
		query.milestoneFeatureDirectories.length > 0 &&
		!query.milestoneFeatureDirectories.includes(directory)
	) {
		return false;
	}
	for (const filter of query.filters ?? []) {
		const actual = feature[filter.field];
		if (!valueMatchesFilter(actual, filter.value)) return false;
	}
	return true;
}

export function isAuditFinding(feature: Feature): boolean {
	const id = feature.directory ?? feature.id;
	return Boolean(feature.auditSource) || /^audit-[a-z][a-z0-9-]*-\d+-/.test(id);
}

/** An audit finding as the project page counts one for its audit-findings sweep: a non-empty
 * auditSource on a record that is not a remediation-* directory. The sweep must work exactly the
 * records the page offered, so this mirrors the page's source label, not isAuditFinding's wider
 * id pattern. */
function isSweepAuditFinding(feature: Feature): boolean {
	const directory = feature.directory ?? feature.id;
	return Boolean(feature.auditSource) && !directory.startsWith('remediation-');
}

export function isRemediationFeature(feature: Feature): boolean {
	const id = feature.directory ?? feature.id;
	return /^remediation(-\d+)?-[a-zA-Z0-9-]+$/.test(id);
}

export function isFeatureComplete(feature: Feature): boolean {
	return feature.status === 'completed' && feature.passes === true;
}

/**
 * Scope the owner has set aside. The record, its spec and its milestone are kept, but it is not
 * work: selection skips it, it is not counted as open or as waiting on approval, and it does not
 * hold its milestone open. Only a person moves a record into or out of this status.
 */
export function isFeatureDeferred(feature: Feature): boolean {
	return feature.status === 'deferred';
}

/** Work that still has to be done: not passing, and not set aside by the owner. */
export function isFeatureOutstanding(feature: Feature): boolean {
	return feature.passes !== true && !isFeatureDeferred(feature);
}

export function classifyFeatureStatusType(feature: Feature): FeatureStatusType {
	if (isAuditFinding(feature)) return 'audit';
	if (isRemediationFeature(feature)) return 'remediation';
	return 'feature';
}

function valueMatchesFilter(actual: unknown, expected: string): boolean {
	if (Array.isArray(actual)) {
		return actual.some((value) => valueMatchesFilter(value, expected));
	}
	const actualString = String(actual ?? '');
	if (!expected.includes('*')) return actualString === expected;
	const pattern = new RegExp(`^${escapeRegExp(expected).replaceAll('\\*', '.*')}$`);
	return pattern.test(actualString);
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function summarizeFeatures(features: Feature[]): FeatureStats {
	const stats: FeatureStats = {
		awaitingAcceptance: features.filter((feature) => feature.status === 'awaiting_acceptance')
			.length,
		blocked: features.filter((feature) => feature.status === 'blocked').length,
		byCategoryPriority: [],
		closed: features.filter(isFeatureComplete).length,
		// Resolved within the array handed in, which every caller populates with the whole inventory.
		// Mirrors the eligibility test in selectFeatureCandidates so the count matches what selection
		// would actually skip.
		deferred: features.filter(isFeatureDeferred).length,
		dependencyBlocked: features.filter(
			(feature) =>
				isFeatureOutstanding(feature) &&
				!isFeatureParked(feature) &&
				!dependenciesAreSatisfied(feature, features),
		).length,
		failing: features.filter(
			(feature) =>
				!isFeatureComplete(feature) &&
				!isFeatureDeferred(feature) &&
				!isFeatureParked(feature),
		).length,
		open: features.filter(
			(feature) => feature.status !== 'completed' && isFeatureOutstanding(feature),
		).length,
		passing: features.filter(isFeatureComplete).length,
		total: features.length,
		waitingApproval: features.filter((feature) => feature.status === 'waiting_approval').length,
	};
	const buckets = new Map<string, FeatureStats['byCategoryPriority'][number]>();
	for (const feature of features) {
		const category = feature.category;
		if (!category) continue;
		const bucket = buckets.get(category) ?? { category, p1: 0, p2: 0, p3: 0, p4: 0, total: 0 };
		bucket.total++;
		const priority = Number(feature.priority);
		if (priority === 1) bucket.p1++;
		if (priority === 2) bucket.p2++;
		if (priority === 3) bucket.p3++;
		if (priority === 4) bucket.p4++;
		buckets.set(category, bucket);
	}
	stats.byCategoryPriority = [...buckets.values()].sort((a, b) =>
		a.category.localeCompare(b.category),
	);
	return stats;
}

/** What keeps selection from picking a record up, whatever milestone it is in. */
export type SelectionBlock =
	{ kind: 'finished' } | { kind: 'parked' } | { kind: 'waiting'; on: string[] };

/**
 * The one statement of when a record can't be selected. Selection filters on it, and a launch that
 * names a record asks it (metadata/record-refusal.ts), so the two can't disagree.
 */
export function selectionBlock(
	feature: Feature,
	allFeatures: Feature[],
): SelectionBlock | undefined {
	if (feature.passes === true || feature.status === 'completed') return { kind: 'finished' };
	if (isFeatureParked(feature) || isFeatureDeferred(feature)) return { kind: 'parked' };
	const on = unsatisfiedDependencies(feature, allFeatures);
	return on.length === 0 ? undefined : { kind: 'waiting', on };
}

/** Full selection ranking (in_progress first, then priority, then id) with every ineligible
 * feature filtered out. Exposed so lease-aware selection can walk past candidates leased by a
 * concurrent run instead of only ever seeing the single top pick. */
export function selectFeatureCandidates(
	features: Feature[],
	options: FeatureSelectionOptions = {},
): Feature[] {
	const allFeatures = options.allFeatures ?? features;
	return features
		.filter((feature) => options.includeAudit || !isAuditFinding(feature))
		.filter((feature) => selectionBlock(feature, allFeatures) === undefined)
		.sort((a, b) => {
			const statusRank = (value: Feature) => (value.status === 'in_progress' ? 0 : 1);
			const priority = (value: Feature) => Number(value.priority ?? 999);
			return (
				statusRank(a) - statusRank(b) ||
				priority(a) - priority(b) ||
				(a.directory ?? a.id).localeCompare(b.directory ?? b.id)
			);
		});
}

export function selectNextFeature(
	features: Feature[],
	options: FeatureSelectionOptions = {},
): Feature | undefined {
	return selectFeatureCandidates(features, options)[0];
}

/**
 * The dependencies that would stop selection picking this feature up: a ref nothing resolves to, or
 * a record that resolves but is not complete. Returned in declaration order and named exactly as the
 * record declares them, because a surface that reports a feature as blocked has to be able to say
 * which prerequisite the operator should go and look at.
 */
export function unsatisfiedDependencies(feature: Feature, allFeatures: Feature[]): string[] {
	const dependencies = feature.dependencies ?? [];
	if (dependencies.length === 0) return [];
	const byRef = indexFeaturesByRef(allFeatures);
	return dependencies.filter((dependencyId) => {
		const dependency = byRef.get(dependencyId);
		return dependency === undefined || !isFeatureComplete(dependency);
	});
}

/** The same rule as a yes/no, for callers that need the verdict rather than the reason. */
export function dependenciesAreSatisfied(feature: Feature, allFeatures: Feature[]): boolean {
	return unsatisfiedDependencies(feature, allFeatures).length === 0;
}
