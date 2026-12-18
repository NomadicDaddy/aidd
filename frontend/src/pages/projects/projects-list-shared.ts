import type {
	MaturityStageId,
	ProjectAssuranceBucket,
	ProjectAuthMode,
	ProjectCliBinary,
	ProjectContainerImage,
	ProjectCriticality,
	ProjectDataSensitivity,
	ProjectDeployment,
	ProjectExternalIntegrations,
	ProjectMetadata,
	ProjectPhase,
	ProjectReleaseArtifacts,
	ProjectSyncState,
	ProjectTemplateOrigin,
	ProjectUsageTotals,
} from '../../api/types.ts';
import type { BadgeTone } from '../../lib/projectPresentation.ts';

import { formatCompactNumber, formatUsd } from '../../lib/formatters.ts';

export const PHASES: ReadonlySet<ProjectPhase> = new Set(['coding', 'initializer', 'onboarding']);

export type MaturityFilter = 'all' | 'complete' | 'incomplete' | MaturityStageId;

export const MATURITY_FILTERS: ReadonlySet<MaturityFilter> = new Set([
	'all',
	'audited',
	'complete',
	'engaged',
	'incomplete',
	'mapped',
	'planned',
	'shipped',
	'specified',
	'structured',
]);

export const maturityFilterLabels: Record<MaturityFilter, string> = {
	all: 'All maturity',
	audited: 'In audited',
	complete: '100% complete',
	engaged: 'In engaged',
	incomplete: 'Under 100%',
	mapped: 'In mapped',
	planned: 'In planned',
	shipped: 'In release evidence',
	specified: 'In specified',
	structured: 'In structured',
};

export const dataSensitivityLabels: Record<ProjectDataSensitivity, string> = {
	confidential: 'Confidential',
	low: 'Low',
	none: 'None',
	personal: 'Personal',
	regulated: 'Regulated',
};

export const deploymentLabels: Record<ProjectDeployment, string> = {
	cloud: 'Cloud',
	lan: 'LAN',
	local: 'Local',
	private_server: 'Private server',
	public_server: 'Public server',
};

export const authModeLabels: Record<ProjectAuthMode, string> = {
	local_owner: 'Local owner',
	login: 'Login',
	none: 'None',
	rbac: 'RBAC',
	tenant_rbac: 'Tenant RBAC',
};

export const criticalityLabels: Record<ProjectCriticality, string> = {
	business_critical: 'Business critical',
	operational: 'Operational',
	toy: 'Toy',
	utility: 'Utility',
};

export const externalIntegrationLabels: Record<ProjectExternalIntegrations, string> = {
	financial_or_security: 'Financial/security',
	none: 'None',
	read_only: 'Read-only',
	write_capable: 'Write-capable',
};

export const containerImageLabels: Record<ProjectContainerImage, string> = {
	local_only: 'Built locally',
	none: 'None',
	published: 'Published',
};

export const cliBinaryLabels: Record<ProjectCliBinary, string> = {
	none: 'None',
	packaged_binary: 'Packaged binary',
	script_entry: 'Script entry',
};

export const templateOriginLabels: Record<ProjectTemplateOrigin, string> = {
	none: 'None',
	spernakit: 'Spernakit',
};

export const releaseArtifactLabels: Record<ProjectReleaseArtifacts, string> = {
	binary_archives: 'Binary archives',
	none: 'None',
	source_only: 'Source only',
};

export const bucketOptions: ProjectAssuranceBucket[] = [
	'prototype_archive',
	'single_user_local',
	'multi_user_local',
	'private_team',
	'internet_single_org',
	'public_multi_tenant',
	'critical_regulated',
];
export const PROFILE_BUCKETS: ReadonlySet<ProjectAssuranceBucket> = new Set(bucketOptions);
export const dataSensitivityOptions: ProjectDataSensitivity[] = [
	'none',
	'low',
	'personal',
	'confidential',
	'regulated',
];
export const deploymentOptions: ProjectDeployment[] = [
	'local',
	'lan',
	'private_server',
	'public_server',
	'cloud',
];
export const authModeOptions: ProjectAuthMode[] = [
	'none',
	'local_owner',
	'login',
	'rbac',
	'tenant_rbac',
];
export const criticalityOptions: ProjectCriticality[] = [
	'toy',
	'utility',
	'operational',
	'business_critical',
];
export const externalIntegrationOptions: ProjectExternalIntegrations[] = [
	'none',
	'read_only',
	'write_capable',
	'financial_or_security',
];
export const containerImageOptions: ProjectContainerImage[] = ['none', 'local_only', 'published'];
export const cliBinaryOptions: ProjectCliBinary[] = ['none', 'script_entry', 'packaged_binary'];
export const templateOriginOptions: ProjectTemplateOrigin[] = ['none', 'spernakit'];
export const releaseArtifactOptions: ProjectReleaseArtifacts[] = [
	'none',
	'source_only',
	'binary_archives',
];

// `artifactTone` and `bucketLabels` live in lib/projectPresentation.ts: the dashboard, audits and
// diary pages read them too, and a page directory is not a shared layer.
//
// `profileBucketTone` was deleted here. It spent four of the six status tones on the assurance
// bucket, so a correctly-configured regulated project rendered red on three separate surfaces while
// nothing was wrong. The bucket is a configuration reading; `bucketLabels` already names it.

/**
 * Idle is a resting state, so it is neutral like `unknown`. It was emerald, which lib/tones.ts
 * keeps for a healthy or successful outcome, and nearly every row sits idle, so the Sync column was
 * a stack of green chips beside the Git column's green 'main clean' chips, and the one red error
 * competed with about a hundred of them. The relative age beneath already says the sync is
 * current.
 */
export function syncTone(state: ProjectSyncState): BadgeTone {
	if (state === 'error') return 'red';
	if (state === 'syncing') return 'teal';
	return 'neutral';
}

export function formatAppVersion(appVersion: ProjectMetadata['appVersion']): string {
	return appVersion ? `v${appVersion}` : 'Not declared';
}

export function formatTemplateVersion({
	stack,
	templateVersion,
}: Pick<ProjectMetadata, 'stack' | 'templateVersion'>): string {
	if (templateVersion) return `spk ${templateVersion}`;
	if (stack.family === 'spernakit') return 'Template version not declared';
	return 'Not template-based';
}

type ReportedCostTotals = Pick<ProjectUsageTotals, 'reportedCostUsd' | 'runsWithReportedCost'>;

export function formatReportedCost(totals: ReportedCostTotals): string {
	return totals.runsWithReportedCost > 0 ? formatUsd(totals.reportedCostUsd) : 'Unknown';
}

export function formatProjectTokenCount(totals: Pick<ProjectUsageTotals, 'totalTokens'>): string {
	return `${formatCompactNumber(totals.totalTokens)} tokens`;
}

export function formatProjectListReportedCost(totals: ReportedCostTotals): string {
	return totals.runsWithReportedCost > 0 ? formatReportedCost(totals) : '—';
}
