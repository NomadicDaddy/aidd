import type { ProjectDetail, ProjectRoadmapSummary } from '../../../api/types.ts';

import { CardSortControl } from '../../../components/shared/CardSortControl.tsx';
import { EmptyState } from '../../../components/shared/EmptyState.tsx';
import { Pagination } from '../../../components/shared/Pagination.tsx';
import { TabIntro } from '../../../components/shared/TabIntro.tsx';
import { Card } from '../../../components/ui/card.tsx';
import { AuditFindingsWork } from './AuditFindingsWork.tsx';
import { FeatureDetailsDialog } from './FeatureDetailsDialog.tsx';
import { FeatureDispositionDialogs } from './FeatureDispositionDialogs.tsx';
import { featureFilterRegister } from './featureFilterRegister.ts';
import { FeatureFilters } from './FeatureFilters.tsx';
import { FeatureLaunchTargetRow } from './FeatureLaunchTargetRow.tsx';
import { FeatureMobileCard } from './FeatureMobileCard.tsx';
import { FeatureRoadmapGateCallout } from './FeatureRoadmapGateCallout.tsx';
import { FEATURE_SORT_COLUMNS } from './features-list-sort.ts';
import { FeaturesDesktopTable } from './FeaturesDesktopTable.tsx';
import { featureDirectory } from './featuresUtils.ts';
import { FEATURES_PAGE_SIZE, stringValue } from './shared.ts';
import { useFeaturesTab } from './useFeaturesTab.ts';

export function FeaturesTab({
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
	const {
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
		onPriorityChange,
		onSourceChange,
		onStatusChange,
		onWorkAuditFindings,
		page,
		pendingDelete,
		pendingDismissal,
		prioritiesAreUniform,
		priorityFilter,
		query,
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
	} = useFeaturesTab({ features, projectId, projectPath, roadmap });
	const deemphasizePriority = prioritiesAreUniform;
	const auditFindingsWork =
		auditFindingsCount > 0 ? (
			<AuditFindingsWork
				count={auditFindingsCount}
				disabled={isMutating || hasActiveRun}
				onWork={onWorkAuditFindings}
				source={auditFindingsSource}
			/>
		) : null;
	const emptyFilters = featureFilterRegister(
		{ milestoneFilter, priorityFilter, query, sourceFilter, statusFilter },
		{ filterMilestoneOptions, filterPriorityOptions, sourceOptions },
		resetFilters,
	);
	if (total === 0) {
		return (
			<EmptyState>
				This project has no features in <code>.aidd/features</code> yet.
			</EmptyState>
		);
	}
	return (
		<div className="space-y-4">
			<TabIntro
				description="Each feature's status, priority, milestone and dependencies."
				title="Features"
			/>
			<FeatureFilters
				filteredTotal={filteredTotal}
				hasFilters={hasFilters}
				milestoneFilter={milestoneFilter}
				milestoneOptions={filterMilestoneOptions}
				onFilterChange={updateFilterParam}
				onResetFilters={resetFilters}
				priorityFilter={priorityFilter}
				priorityOptions={filterPriorityOptions}
				query={query}
				sourceFilter={sourceFilter}
				sourceOptions={sourceOptions}
				statusFilter={statusFilter}
				total={total}
			/>
			<FeatureRoadmapGateCallout onShowUnassigned={showUnassigned} roadmap={roadmap} />

			{/* With the table hidden by filters, the findings action keeps its own card, capped at the
			    104rem column the toolbar and table share; otherwise it rides in the table's strip. */}
			{auditFindingsWork && filteredTotal === 0 ? (
				<Card className="flex max-w-[104rem] flex-wrap items-center gap-2">
					{auditFindingsWork}
				</Card>
			) : null}
			{filteredTotal === 0 ? (
				<EmptyState filterReset="toolbar" filters={emptyFilters}>
					No features match the active filters.
				</EmptyState>
			) : null}
			{filteredTotal > 0 ? (
				<Card className="@container max-w-[104rem] overflow-hidden p-0">
					<FeatureLaunchTargetRow
						actions={auditFindingsWork}
						onChange={setLaunchTarget}
						projectDir={projectPath}
						value={launchTarget}
					/>
					<FeaturesDesktopTable
						decisions={decisions}
						deemphasizePriority={deemphasizePriority}
						inventory={features}
						isMutating={isMutating}
						launchingFeature={launchingFeature}
						milestoneOptions={milestoneOptions}
						onApprove={onApprove}
						onDecisionChange={(directory, value) =>
							setDecisions((current) => ({ ...current, [directory]: value }))
						}
						onDelete={onDelete}
						onLaunchRun={onLaunchRun}
						onMilestoneChange={onMilestoneChange}
						onPriorityChange={onPriorityChange}
						onSelect={setSelectedFeature}
						onSourceChange={onSourceChange}
						onStatusChange={onStatusChange}
						onToggleSort={toggleSort}
						query={query}
						roadmap={roadmap}
						rows={slice}
						runActive={hasActiveRun}
						sortDir={sortDir}
						sortKey={sortKey}
					/>
					<div className="flex flex-col gap-3 p-4 @min-[61rem]:hidden">
						<CardSortControl
							onToggleSort={toggleSort}
							options={FEATURE_SORT_COLUMNS}
							phoneInset={false}
							sortDir={sortDir}
							sortKey={sortKey}
						/>
						{slice.map((feature) => {
							const directory = featureDirectory(feature);
							return (
								<FeatureMobileCard
									decision={decisions[directory] ?? ''}
									deemphasizePriority={deemphasizePriority}
									disabled={isMutating}
									feature={feature}
									inventory={features}
									key={feature.id || stringValue(feature, 'id')}
									launching={launchingFeature === directory}
									milestoneOptions={milestoneOptions}
									onApprove={onApprove}
									onDecisionChange={(value) =>
										setDecisions((current) => ({
											...current,
											[directory]: value,
										}))
									}
									onDelete={onDelete}
									onLaunchRun={onLaunchRun}
									onMilestoneChange={onMilestoneChange}
									onPriorityChange={onPriorityChange}
									onSelect={setSelectedFeature}
									onSourceChange={onSourceChange}
									onStatusChange={onStatusChange}
									query={query}
									roadmap={roadmap}
									runActive={hasActiveRun}
								/>
							);
						})}
					</div>
					<Pagination
						onChange={setPage}
						page={page}
						pageSize={FEATURES_PAGE_SIZE}
						total={filteredTotal}
					/>
				</Card>
			) : null}
			{selectedFeature ? (
				<FeatureDetailsDialog
					feature={selectedFeature}
					features={features}
					onClose={() => setSelectedFeature(null)}
					projectId={projectId}
				/>
			) : null}
			<FeatureDispositionDialogs
				deletePending={deleteFeature.isPending}
				dismissPending={dismissFeature.isPending}
				onCancelDelete={() => {
					if (!deleteFeature.isPending) setPendingDelete(null);
				}}
				onCancelDismissal={() => {
					if (!dismissFeature.isPending) setPendingDismissal(null);
				}}
				onConfirmDelete={confirmDelete}
				onConfirmDismissal={confirmDismissal}
				pendingDelete={pendingDelete}
				pendingDismissal={pendingDismissal}
			/>
		</div>
	);
}
