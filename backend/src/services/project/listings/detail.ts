import type { Roadmap } from 'aidd-shared/metadata/roadmap';

import { createAuditFreshnessContext } from 'aidd-shared/metadata/audit-freshness';
import { summarizeFeatures } from 'aidd-shared/metadata/features';
import { detectInitialPhase } from 'aidd-shared/metadata/onboarding';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { basename, resolve } from 'node:path';

import type { ProjectDetailDto, ProjectSummaryDto } from '../../../types.ts';

import { buildProjectRouteIds, encodeProjectId } from '../../../paths.ts';
import { buildDirectorProjectPriority } from '../../directorPriority.ts';
import { readReleaseEvidence } from '../../maturity/releaseEvidence.ts';
import { emptyCoverage } from '../../maturityCompute.ts';
import { gatherProjectMetadata } from '../../projectMetadata.ts';
import { evaluatePersistedProjectImplementationState } from '../implementation.ts';
import {
	toWebFeatureStats,
	toWebFeatureStatusEntries,
	toWebFeatureSummary,
	withRoadmapMilestones,
} from './featureMappers.ts';
import { runFreshArtifactCheck } from './freshArtifactCheck.ts';
import {
	discoverProjects,
	healthyPriorityHealth,
	type ListingsContext,
	resolveContainingRoot,
} from './shared.ts';

export async function getProjectDetail(
	ctx: ListingsContext,
	projectId: string,
): Promise<ProjectDetailDto> {
	const projectDir = await ctx.resolveDiscoveredProject(projectId);
	const store = new FileAiddStore(projectDir);
	const [discovery, features, phase] = await Promise.all([
		discoverProjects(ctx),
		store.listFeatures({ includeAudit: true }),
		detectInitialPhase(projectDir),
	]);
	const routeId =
		buildProjectRouteIds(discovery.projects.map((project) => project.path)).get(
			resolve(projectDir),
		) ?? basename(projectDir);
	const featureSummary = toWebFeatureSummary(features);
	const featureStatus = toWebFeatureStatusEntries(features);
	const featureStats = toWebFeatureStats(summarizeFeatures(features));
	const auditFreshnessContext = createAuditFreshnessContext();
	const containingRoot = resolveContainingRoot(ctx.config.allowedRoots, projectDir);
	// Git runs here and never in the list. Started now, it overlaps the file reads below, and it
	// resolves to `unavailable` rather than rejecting.
	const releaseEvidencePending = readReleaseEvidence(projectDir);

	// Check the artifacts on disk before gatherProjectMetadata, so maturity and the rest of the
	// response agree: a saved .artifacts-check.json can predate roadmap.json, which metadata reads
	// fresh. The projects list scores maturity on the same read-only check, so both show one
	// coverage figure; only this view saves the check.
	const fresh = await runFreshArtifactCheck(projectDir, { write: true });
	const freshArtifactCheck = fresh?.summary;
	const rawArtifactCheck: unknown = fresh?.raw;
	const artifactHealth: ProjectSummaryDto['artifactHealth'] = fresh?.health ?? 'unknown';

	const metadata = await gatherProjectMetadata(projectDir, store, {
		auditFreshnessContext,
		features,
		featureStats,
		stackOptions: {
			containingRoot,
			spernakitFleetManifest: ctx.config.spernakitFleetManifest,
		},
		...(ctx.maturityContext ? { maturityContext: ctx.maturityContext } : {}),
		...(freshArtifactCheck !== undefined ? { artifactCheck: freshArtifactCheck } : {}),
	});
	let roadmap: Roadmap | undefined;
	try {
		roadmap = await store.readRoadmap();
	} catch {
		roadmap = undefined;
	}
	const metadataArtifactCheck = freshArtifactCheck ?? metadata.artifactCheck;
	const { maturityDetail, ...metadataRest } = metadata;
	// Only a project short of coding needs an activity lookup; at coding the readiness verdict is
	// decided by features and the roadmap, and querying runs would answer a question nobody asked.
	const setupActivity =
		phase !== 'coding' && ctx.setupActivityProvider
			? await ctx.setupActivityProvider(projectDir)
			: null;
	const implementation = await evaluatePersistedProjectImplementationState(
		projectDir,
		phase,
		features,
		roadmap,
		setupActivity,
	);
	const summary: ProjectDetailDto = {
		activeRuns: { count: 0, latestRunId: null },
		artifactCheck: rawArtifactCheck,
		artifactHealth,
		features: withRoadmapMilestones(features, roadmap),
		featureStats,
		featureStatus,
		featureSummary,
		id: encodeProjectId(projectDir),
		implementation,
		maturityDetail: maturityDetail ?? {
			auditCoverage: emptyCoverage(),
			auditProfileBucket: null,
			auditProfileLabel: null,
			coverage: emptyCoverage(),
			currentStageId: null,
			currentStageLabel: null,
			features: { open: 0, passing: 0, total: 0 },
			nextAction: null,
			nextArtifactLabel: null,
			nextArtifactSlug: null,
			percent: 0,
			refreshActions: [],
			stages: [],
			stageStatuses: [],
			state: 'unavailable',
		},
		metadata: { ...metadataRest, artifactCheck: metadataArtifactCheck, phase },
		name: basename(projectDir),
		path: projectDir,
		phase,
		priorityHealth: healthyPriorityHealth,
		releaseEvidence: await releaseEvidencePending,
		root: containingRoot,
		routeId,
		...(roadmap !== undefined ? { roadmap } : {}),
	};
	summary.priorityHealth = (
		await buildDirectorProjectPriority(summary, {
			auditFreshnessContext,
			catalogDir: ctx.catalogDir ?? process.cwd(),
			features,
			...(roadmap !== undefined ? { roadmap } : {}),
		})
	).priorityHealth;
	return summary;
}
