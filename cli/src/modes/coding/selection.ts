import type { ModeContext, SelectedWork } from 'aidd-shared/modes/types';
import type { RunPlan } from 'aidd-shared/plan/types';

import { type Feature, type FeatureQuery } from 'aidd-shared/metadata/features';
import {
	namedRecord,
	recordRefusal,
	roadmapGateDetail,
	type RoadmapRead,
} from 'aidd-shared/metadata/record-refusal';
import {
	evaluateRoadmapCodingGate,
	type Roadmap,
	type RoadmapCodingGate,
} from 'aidd-shared/metadata/roadmap';
import { buildRoadmapFromFeatures } from 'aidd-shared/metadata/roadmap-build';
import { InvalidRoadmapError } from 'aidd-shared/metadata/store';

export interface RoadmapScopedQuery {
	gate: null | RoadmapCodingGate;
	query: FeatureQuery;
	roadmap: Roadmap;
}

export function featureQuery(plan: RunPlan): FeatureQuery {
	const query: FeatureQuery = { filters: plan.scope.filters };
	if (targetsRecordOrFindings(plan)) query.includeAudit = true;
	// The audit-findings sweep is an explicit opt-in that lifts the default category-Audit
	// exclusion for this run only. An optional source narrows the sweep to one audit's
	// findings by matching each feature's `auditSource`; ordering (severity → priority) is
	// handled downstream by selectNextFeature, whose priority sort already tracks severity
	// (Critical=1 … Low=4). auditOnly keeps ordinary backlog records out of the sweep, which the
	// page offers as "N approved audit findings ready to work".
	if (plan.scope.auditFindings) {
		query.includeAudit = true;
		query.auditOnly = true;
		if (plan.scope.auditFindingsSource) {
			query.filters = [
				...plan.scope.filters,
				{ field: 'auditSource', value: plan.scope.auditFindingsSource },
			];
		}
	}
	if (plan.scope.feature) query.featureDirectory = plan.scope.feature;
	if (plan.prompt.milestone?.featureDirectories) {
		query.milestoneFeatureDirectories = plan.prompt.milestone.featureDirectories;
	}
	return query;
}

// A run that names a record works that one, a finding too, whatever its directory is called.
function targetsRecordOrFindings(plan: RunPlan): boolean {
	if (explicitFeatureTarget(plan) !== undefined) return true;
	return plan.scope.filters.some((filter) => {
		return filter.field === 'id' && filter.value.startsWith('audit-');
	});
}

export function explicitFeatureTarget(plan: RunPlan): string | undefined {
	return namedRecord(plan.scope);
}

// A project without roadmap.json is not "roadmap not applicable" — the coding
// milestone/dependency gate must apply to every project. On first encounter we synthesize a
// single-milestone roadmap from the existing feature inventory (all features → v1.0, dependencies
// preserved) and persist it, so from here on the gate runs exactly as it would for a hand-authored
// roadmap. An invalid (non-ENOENT) roadmap still propagates so the caller can surface it.
async function readOrCreateRoadmap(context: ModeContext, allFeatures: Feature[]): Promise<Roadmap> {
	try {
		return await context.store.readRoadmap();
	} catch (err) {
		if (!isMissingRoadmapError(err)) throw err;
		const roadmap = buildRoadmapFromFeatures(allFeatures);
		await context.store.writeRoadmap(roadmap);
		return roadmap;
	}
}

function isMissingRoadmapError(error: unknown): boolean {
	return (
		typeof error === 'object' &&
		error !== null &&
		'code' in error &&
		(error as { code?: unknown }).code === 'ENOENT'
	);
}

export async function roadmapScopedQuery(
	context: ModeContext,
	query: FeatureQuery,
	allFeatures: Feature[],
): Promise<RoadmapScopedQuery> {
	const roadmap = await readOrCreateRoadmap(context, allFeatures);
	const gate = evaluateRoadmapCodingGate(roadmap, allFeatures);
	if (gate.blocked || gate.activeMilestone === null) return { gate, query, roadmap };
	return {
		gate,
		query: {
			...query,
			milestoneFeatureDirectories: gate.allowedFeatureDirectories,
		},
		roadmap,
	};
}

export function roadmapNoWork(gate: RoadmapCodingGate): SelectedWork {
	return {
		data: {
			roadmapGate: gate,
			totalCandidates: 0,
		},
		description: `Roadmap gate blocked coding: ${roadmapGateDetail(gate)}`,
		id: 'no-work',
		kind: 'none',
	};
}

function invalidRoadmapGate(error: unknown) {
	const detail = roadmapErrorDetail(error);
	return {
		activeMilestone: null,
		allowedFeatureDirectories: [],
		blocked: true,
		blockReason: 'invalid_roadmap',
		errorMessage: detail.message,
		...(detail.filePath !== undefined ? { errorFilePath: detail.filePath } : {}),
		...(detail.position !== undefined ? { errorPosition: detail.position } : {}),
		...(detail.snippet !== undefined ? { errorSnippet: detail.snippet } : {}),
	};
}

export function invalidRoadmapNoWork(error: unknown): SelectedWork {
	const roadmapGate = invalidRoadmapGate(error);
	return {
		data: { roadmapGate, totalCandidates: 0 },
		description: `Roadmap gate blocked coding: roadmap.json is invalid (${roadmapGate.errorMessage})`,
		id: 'no-work',
		kind: 'none',
	};
}

/**
 * The no-work answer for a run whose named record can't be built, with the sentence a launch of it
 * is refused with. Only a roadmap reason carries the gate, which is what records the run as blocked.
 */
export function refusedRecordNoWork(
	plan: RunPlan,
	allFeatures: Feature[],
	read: RoadmapRead,
	gate: null | RoadmapCodingGate,
): SelectedWork | undefined {
	const target = explicitFeatureTarget(plan);
	const refusal = target && recordRefusal(target, allFeatures, read);
	if (!refusal) return undefined;
	const byRoadmap = refusal.kind === 'roadmap' || refusal.kind === 'outside-milestone';
	const roadmapGate = 'error' in read ? invalidRoadmapGate(read.error) : gate;
	return {
		data: {
			recordRefusal: refusal.kind,
			requestedFeature: refusal.record,
			...(byRoadmap ? { roadmapGate } : {}),
			totalCandidates: 0,
		},
		description: refusal.sentence,
		id: 'no-work',
		kind: 'none',
	};
}

/** The sentence of {@link refusedRecordNoWork}, when that is why an iteration was skipped. */
export function refusedRecordReason(work: SelectedWork | undefined): string | undefined {
	const data = work?.data as { recordRefusal?: unknown } | undefined;
	return data?.recordRefusal === undefined ? undefined : work?.description;
}

function roadmapErrorDetail(error: unknown): {
	filePath?: string;
	message: string;
	position?: { column: number; line: number; offset: number };
	snippet?: string;
} {
	if (error instanceof InvalidRoadmapError) {
		return {
			filePath: error.filePath,
			message: error.message,
			...(error.position !== undefined ? { position: error.position } : {}),
			...(error.snippet !== undefined ? { snippet: error.snippet } : {}),
		};
	}
	return { message: error instanceof Error ? error.message : String(error) };
}

export function milestoneTargetBlockedByRoadmap(
	plan: RunPlan,
	gate: null | RoadmapCodingGate,
): SelectedWork | undefined {
	if (!plan.scope.milestone || !gate || gate.blocked || gate.activeMilestone === null) {
		return undefined;
	}
	if (plan.scope.milestone === gate.activeMilestone) return undefined;
	return {
		data: {
			activeMilestone: gate.activeMilestone,
			requestedMilestone: plan.scope.milestone,
			roadmapGate: gate,
			totalCandidates: 0,
		},
		description: `Roadmap gate blocked coding: requested milestone '${plan.scope.milestone}' is outside active milestone '${gate.activeMilestone}'`,
		id: 'no-work',
		kind: 'none',
	};
}
