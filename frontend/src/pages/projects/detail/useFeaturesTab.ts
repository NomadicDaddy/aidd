import { useState } from 'react';
import { toast } from 'sonner';

import type {
	ProjectDetail,
	ProjectFeature,
	ProjectFeatureStatus,
	ProjectRoadmapSummary,
} from '../../../api/types.ts';
import type { LaunchTargetValue } from '../../../api/types/launchDefaults.ts';

import {
	useApproveProjectFeature,
	useUpdateProjectFeatureMilestone,
	useUpdateProjectFeatureStatus,
} from '../../../hooks/useProjects.ts';
import { useLaunchRun, useRuns } from '../../../hooks/useRuns.ts';
import { clampPage } from '../../../lib/pagination.ts';
import { hasInFlightRun } from '../../../lib/runLiveness.ts';
import { priorityFilterOptions } from './featurePriorityFilters.ts';
import { featureQuietPriority } from './featureQuietPriority.ts';
import { compareFeatures } from './features-list-sort.ts';
import {
	featureDirectory,
	featureMatchesFilters,
	featureSourceLabel,
	milestoneFilterOptions,
	sortedSourceOptions,
	sourceLabelCategory,
} from './featuresUtils.ts';
import { FEATURES_PAGE_SIZE, stringValue } from './shared.ts';
import { useFeatureCategoryUpdate } from './useFeatureCategoryUpdate.ts';
import { useFeatureDispositions } from './useFeatureDispositions.ts';
import { useFeatureFilterParams } from './useFeatureFilterParams.ts';
import { useFeaturePriorityUpdate } from './useFeaturePriorityUpdate.ts';

const AUDIT_SOURCE_FILTER_PREFIX = 'Audit: ';

export function useFeaturesTab({
	features,
	projectId,
	projectPath,
	roadmap,
}: {
	features: ProjectDetail['features'];
	projectId: string;
	projectPath: string;
	roadmap: null | ProjectRoadmapSummary;
}) {
	const [page, setPage] = useState(0);
	const [decisions, setDecisions] = useState<Record<string, string>>({});
	const [selectedFeature, setSelectedFeature] = useState<null | ProjectFeature>(null);
	const [launchingFeature, setLaunchingFeature] = useState<null | string>(null);
	// Tab-level launch target: one chip in the toolbar applies to every feature run
	// launched from this tab (per-row chips would be noise × N rows).
	const [launchTarget, setLaunchTarget] = useState<LaunchTargetValue>({});
	const {
		hasFilters,
		milestoneFilter,
		priorityFilter,
		query,
		resetFilters,
		showUnassigned,
		sortDir,
		sortKey,
		sourceFilter,
		statusFilter,
		toggleSort,
		updateFilterParam,
	} = useFeatureFilterParams(() => setPage(0));
	const approveFeature = useApproveProjectFeature(projectId);
	const dispositions = useFeatureDispositions(projectId);
	const {
		confirmDelete,
		confirmDismissal,
		deleteFeature,
		dismissFeature,
		onDelete,
		pendingDelete,
		pendingDismissal,
		setPendingDelete,
		setPendingDismissal,
	} = dispositions;
	const updateFeatureMilestone = useUpdateProjectFeatureMilestone(projectId);
	const updateFeatureStatus = useUpdateProjectFeatureStatus(projectId);
	const updateFeaturePriority = useFeaturePriorityUpdate(projectId);
	const updateFeatureSource = useFeatureCategoryUpdate(projectId);
	const launchRun = useLaunchRun();
	const runs = useRuns(projectPath);
	// A run launched from a feature row gives only a transient toast; without an on-row signal the
	// Launch button re-enables the moment the toast fades, so it looks like you can launch the same
	// feature over and over. Mirror the page-level ActiveRunsBanner here: while any run for this
	// project is in progress, the row reflects it (button disabled + "Run active") so a launch is
	// clearly registered. Same `useRuns(projectPath)` source the banner uses (deduped by key).
	const hasActiveRun = hasInFlightRun(runs.data?.pages.flatMap((page) => page.runs) ?? []);
	const total = features.length;
	const milestoneOptions = roadmap?.milestoneOrder ?? Object.keys(roadmap?.milestones ?? {});
	const sourceOptions = sortedSourceOptions(features);
	const filterMilestoneOptions = milestoneFilterOptions(features, roadmap);
	const filterPriorityOptions = priorityFilterOptions(features);
	const filteredFeatures = features
		.filter((feature) =>
			featureMatchesFilters(feature, {
				milestoneFilter,
				priorityFilter,
				query,
				sourceFilter,
				statusFilter,
			}),
		)
		.toSorted((left, right) => compareFeatures(left, right, sortKey, sortDir, roadmap));
	const filteredTotal = filteredFeatures.length;
	const quietPriority = featureQuietPriority(filteredFeatures);
	// Another project starts at the first page, and a shrinking result set pulls the page back into
	// range. Both adjust during render.
	const [pagedProjectId, setPagedProjectId] = useState(projectId);
	if (pagedProjectId !== projectId) {
		setPagedProjectId(projectId);
		setPage(0);
	}
	const clampedPage = clampPage(page, filteredTotal, FEATURES_PAGE_SIZE);
	if (clampedPage !== page) setPage(clampedPage);
	const pageStart = page * FEATURES_PAGE_SIZE;
	const slice = filteredFeatures.slice(pageStart, pageStart + FEATURES_PAGE_SIZE);
	const isMutating =
		approveFeature.isPending ||
		deleteFeature.isPending ||
		dismissFeature.isPending ||
		updateFeatureMilestone.isPending ||
		updateFeaturePriority.isPending ||
		updateFeatureSource.isPending ||
		updateFeatureStatus.isPending ||
		launchRun.isPending;

	function onApprove(feature: ProjectFeature, decisionRequired: boolean): void {
		const featureId = featureDirectory(feature);
		const decision = decisions[featureId]?.trim() ?? '';
		if (decisionRequired && decision.length === 0) {
			toast.error('Decision is required');
			return;
		}
		const variables: { decision?: string; decisionRequired: boolean; featureId: string } = {
			decisionRequired,
			featureId,
		};
		if (decision.length > 0) variables.decision = decision;
		approveFeature.mutate(variables, {
			onError: (error) =>
				toast.error(error instanceof Error ? error.message : 'Failed to approve feature'),
			onSuccess: () => {
				setDecisions((current) => ({ ...current, [featureId]: '' }));
				toast.success('Feature approved');
			},
		});
	}

	function onStatusChange(feature: ProjectFeature, status: ProjectFeatureStatus): void {
		updateFeatureStatus.mutate(
			{ featureId: featureDirectory(feature), status },
			{
				onError: (error) =>
					toast.error(error instanceof Error ? error.message : 'Failed to update status'),
				onSuccess: () => toast.success('Feature status updated'),
			},
		);
	}

	// The audit-findings sweep is scoped by the active source filter: a specific "Audit: X"
	// filter narrows the sweep to that audit's findings; any broader filter sweeps all approved
	// findings. Eligible = an audit finding that is not passing and not waiting on approval.
	const auditFindingsSource = sourceFilter.startsWith(AUDIT_SOURCE_FILTER_PREFIX)
		? sourceFilter.slice(AUDIT_SOURCE_FILTER_PREFIX.length)
		: undefined;
	const eligibleAuditFindings = features.filter((feature) => {
		if (sourceLabelCategory(featureSourceLabel(feature)) !== 'audit') return false;
		if (feature.passes === true) return false;
		const status = stringValue(feature, 'status');
		if (status !== 'backlog' && status !== 'in_progress') return false;
		return auditFindingsSource
			? stringValue(feature, 'auditSource') === auditFindingsSource
			: true;
	});
	const auditFindingsCount = eligibleAuditFindings.length;

	function onWorkAuditFindings(): void {
		launchRun.mutate(
			{
				auditFindings: true,
				mode: 'coding',
				projectDir: projectPath,
				...(auditFindingsSource ? { auditFindingsSource } : {}),
				...(launchTarget.backend ? { backend: launchTarget.backend } : {}),
				...(launchTarget.model ? { model: launchTarget.model } : {}),
				...(launchTarget.reasoningEffort
					? { reasoningEffort: launchTarget.reasoningEffort }
					: {}),
			},
			{
				onError: (error) =>
					toast.error(
						error instanceof Error
							? error.message
							: 'Failed to launch audit-findings run',
					),
				onSuccess: () => toast.success('Audit-findings sweep launched'),
			},
		);
	}

	function onLaunchRun(feature: ProjectFeature): void {
		const featureId = featureDirectory(feature);
		setLaunchingFeature(featureId);
		launchRun.mutate(
			{
				feature: featureId,
				mode: 'coding',
				projectDir: projectPath,
				...(launchTarget.backend ? { backend: launchTarget.backend } : {}),
				...(launchTarget.model ? { model: launchTarget.model } : {}),
				...(launchTarget.reasoningEffort
					? { reasoningEffort: launchTarget.reasoningEffort }
					: {}),
			},
			{
				onError: (error) =>
					toast.error(
						error instanceof Error ? error.message : 'Failed to launch coding run',
					),
				onSettled: () => setLaunchingFeature(null),
				onSuccess: () => toast.success('Feature-specific coding run launched'),
			},
		);
	}

	function onMilestoneChange(feature: ProjectFeature, milestone: string): void {
		updateFeatureMilestone.mutate(
			{ featureId: featureDirectory(feature), milestone },
			{
				onError: (error) =>
					toast.error(
						error instanceof Error ? error.message : 'Failed to update milestone',
					),
				onSuccess: () => toast.success('Feature milestone updated'),
			},
		);
	}

	return {
		auditFindingsCount,
		auditFindingsSource,
		confirmDelete,
		confirmDismissal,
		decisions,
		deleteFeature,
		dismissFeature,
		filteredTotal,
		filterMilestoneOptions,
		filterPriorityOptions,
		hasActiveRun,
		hasFilters,
		isMutating,
		launchingFeature,
		launchTarget,
		milestoneFilter,
		milestoneOptions,
		onApprove,
		onDelete,
		onLaunchRun,
		onMilestoneChange,
		onPriorityChange: updateFeaturePriority.onPriorityChange,
		onSourceChange: updateFeatureSource.onSourceChange,
		onStatusChange,
		onWorkAuditFindings,
		page,
		pendingDelete,
		pendingDismissal,
		priorityFilter,
		query,
		quietPriority,
		resetFilters,
		selectedFeature,
		setDecisions,
		setLaunchTarget,
		setPage,
		setPendingDelete,
		setPendingDismissal,
		setSelectedFeature,
		showUnassigned,
		slice,
		sortDir,
		sortKey,
		sourceFilter,
		sourceOptions,
		statusFilter,
		toggleSort,
		total,
		updateFilterParam,
	};
}
