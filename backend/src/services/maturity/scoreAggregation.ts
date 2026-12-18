import type { ProjectAssuranceProfile } from 'aidd-shared';

import {
	type AuditProfileMapping,
	type AuditProfileOverrides,
	isAuditApplicableToProject,
} from 'aidd-shared';
import { createAuditFreshnessContext } from 'aidd-shared/metadata/audit-freshness';
import {
	loadAuditProfileMapping,
	loadAuditProfileOverrides,
} from 'aidd-shared/metadata/audit-profile-mapping';
import { MATURITY_STAGES, type MaturityStageDef } from 'aidd-shared/metadata/maturity';
import { readProjectAuditEvidence } from 'aidd-shared/metadata/project-surfaces';

import type {
	MaturityArtifactDto,
	MaturityAuditEntryDto,
	MaturityBadgeDto,
	MaturityDto,
	MaturityStageDto,
	MaturityStageId,
	MaturityState,
	MaturityWaiverDto,
} from '../../types.ts';
import type { MaturityComputeInput } from './artifactClassification.ts';

import { classifyArtifact, classifyAuditEntry } from './artifactClassification.ts';
import { buildNextAction, buildRefreshActions } from './maturityActions.ts';
import { coverageOf, coveragePercent, stageStatusOf, sumCoverage } from './maturityCoverage.ts';
import { auditWaiver, loadMaturityWaivers, waivedStatus } from './maturityWaivers.ts';

// Deploy config is only meaningful evidence when the profile says the app
// leaves the local machine — mirrors how audit applicability filters the
// audited stage. A local-only project still ships via runbook + release tag.
function shippedArtifactApplies(slug: string, profile: ProjectAssuranceProfile): boolean {
	if (slug !== 'deploy-config') return true;
	return profile.deployment !== 'local';
}

function bucketLabel(bucket: ProjectAssuranceProfile['bucket']): string {
	switch (bucket) {
		case 'critical_regulated':
			return 'Critical';
		case 'internet_single_org':
			return 'Internet org';
		case 'multi_user_local':
			return 'Multi-user local';
		case 'private_team':
			return 'Private team';
		case 'prototype_archive':
			return 'Archive';
		case 'public_multi_tenant':
			return 'Multi-tenant';
		case 'single_user_local':
			return 'Single-user local';
		default:
			return bucket;
	}
}

async function classifyStageArtifacts(
	stageDef: MaturityStageDef,
	input: MaturityComputeInput,
	waivers: ReadonlyMap<string, MaturityWaiverDto>,
): Promise<MaturityArtifactDto[]> {
	const applicableArtifacts =
		stageDef.id === 'shipped'
			? stageDef.artifacts.filter((ref) => shippedArtifactApplies(ref.slug, input.profile))
			: stageDef.artifacts;
	const artifacts: MaturityArtifactDto[] = [];
	for (const artifactRef of applicableArtifacts) {
		const classified = await classifyArtifact(artifactRef, input);
		const waiver = waivers.get(artifactRef.slug);
		artifacts.push({
			kind: artifactRef.kind,
			label: artifactRef.label,
			mtime: classified.mtime,
			required: artifactRef.required,
			slug: artifactRef.slug,
			status: waivedStatus(waiver, classified.status),
			...(waiver ? { waiver } : {}),
		});
	}
	return artifacts;
}

function buildStage(
	stageDef: MaturityStageDef,
	artifacts: MaturityArtifactDto[],
): MaturityStageDto {
	const coverage = coverageOf(artifacts);
	return {
		artifacts,
		complete: coverage.covered,
		deferred: coverage.deferred,
		description: stageDef.description,
		id: stageDef.id,
		label: stageDef.label,
		notApplicable: coverage.notApplicable,
		order: stageDef.order,
		required: coverage.applicable,
		status: stageStatusOf(artifacts),
	};
}

export async function computeMaturity(input: MaturityComputeInput): Promise<MaturityDto> {
	const waivers = await loadMaturityWaivers(input.projectDir);
	const stages: MaturityStageDto[] = [];
	const auditEntries: MaturityAuditEntryDto[] = [];
	const auditProfileMapping: AuditProfileMapping = await loadAuditProfileMapping(
		input.auditCatalogDir,
	);
	const auditProfileOverrides: AuditProfileOverrides | null = await loadAuditProfileOverrides(
		input.projectDir,
	);
	const auditFreshnessContext = input.auditFreshnessContext ?? createAuditFreshnessContext();
	for (const stageDef of MATURITY_STAGES) {
		let artifacts: MaturityArtifactDto[] = [];
		if (stageDef.id === 'audited') {
			const evidence = await readProjectAuditEvidence(input.projectDir, auditProfileMapping);
			const applicable = input.auditCatalogNames.filter((name) =>
				isAuditApplicableToProject(
					input.profile,
					evidence,
					name,
					auditProfileMapping,
					auditProfileOverrides,
				),
			);
			// Classify concurrently. Each audit's freshness check spawns `git log --numstat`
			// from that report's recorded head, and awaiting them one at a time serialised
			// every one of those subprocesses: 39 audits resolved to 8 distinct git
			// invocations totalling ~700 ms of the endpoint's ~1.0 s, two of them ~295 ms
			// apiece because they walk 266 commits. Run concurrently they cost about as much
			// as the slowest one. The numstat cache in AuditFreshnessContext stores promises
			// rather than values, so concurrent callers with identical arguments still share
			// a single subprocess instead of racing to spawn duplicates. Promise.all
			// preserves input order, so the artifact and entry lists are unchanged.
			const classifications = await Promise.all(
				applicable.map((auditName) =>
					classifyAuditEntry(
						auditName,
						input.projectDir,
						auditWaiver(waivers, auditName),
						input.auditCompletions.get(auditName),
						auditFreshnessContext,
					),
				),
			);
			for (const classification of classifications) {
				artifacts.push(classification.artifact);
				auditEntries.push(classification.entry);
			}
		} else {
			artifacts = await classifyStageArtifacts(stageDef, input, waivers);
		}
		stages.push(buildStage(stageDef, artifacts));
	}
	const firstIncomplete = stages.find((s) => s.status !== 'complete');
	const currentStage = firstIncomplete ?? null;
	const coverage = sumCoverage(stages.map((stage) => coverageOf(stage.artifacts)));
	const auditStage = stages.find((stage) => stage.id === 'audited');
	const { open, passing, total } = input.featureStats;
	const nextAction = currentStage ? buildNextAction(currentStage, auditEntries) : null;
	const nextArtifact =
		currentStage?.artifacts.find((a) => a.required && a.status === 'missing') ??
		currentStage?.artifacts.find((a) => a.required && a.status === 'stale') ??
		null;
	const stageStatuses: MaturityBadgeDto['stageStatuses'] = stages.map((stage) => ({
		id: stage.id,
		label: stage.label,
		status: stage.status,
	}));
	return {
		auditCoverage: coverageOf(auditStage?.artifacts ?? []),
		auditProfileBucket: input.profile.bucket,
		auditProfileLabel: bucketLabel(input.profile.bucket),
		coverage,
		currentStageId: (currentStage?.id ?? null) as MaturityStageId | null,
		currentStageLabel: currentStage?.label ?? null,
		features: { open, passing, total },
		nextAction,
		nextArtifactLabel: nextArtifact?.label ?? null,
		nextArtifactSlug: nextArtifact?.slug ?? null,
		percent: coveragePercent(coverage),
		refreshActions: buildRefreshActions(stages, auditEntries),
		stages,
		stageStatuses,
		state: maturityState(stages.length, currentStage !== null),
	};
}

// A first gap when a stage is incomplete; complete only when there are stages and all are; no
// stages at all is no score to claim complete on.
function maturityState(stageCount: number, hasGap: boolean): MaturityState {
	if (hasGap) return 'gap';
	if (stageCount > 0) return 'complete';
	return 'unavailable';
}

export function toMaturityBadge(detail: MaturityDto): MaturityBadgeDto {
	return {
		coverage: detail.coverage,
		currentStageId: detail.currentStageId,
		currentStageLabel: detail.currentStageLabel,
		nextArtifactLabel: detail.nextArtifactLabel,
		nextArtifactSlug: detail.nextArtifactSlug,
		percent: detail.percent,
		stageStatuses: detail.stageStatuses,
		state: detail.state,
	};
}
