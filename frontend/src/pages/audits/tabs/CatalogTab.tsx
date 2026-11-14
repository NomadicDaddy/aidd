import { useState } from 'react';
import { toast } from 'sonner';

import { ErrorState } from '../../../components/shared/ErrorState.tsx';
import { SkeletonRows } from '../../../components/shared/LoadingState.tsx';
import { CardHeader } from '../../../components/ui/card.tsx';
import {
	useAuditDefinition,
	useAuditManager,
	useSaveAuditDefinition,
} from '../../../hooks/useAudits.ts';
import { useSettingsConfig, useUpdateSettingsConfig } from '../../../hooks/useSettings.ts';
import {
	clearVisibleAudits as clearVisibleAuditsHelper,
	deriveVisibleSelection,
	selectVisibleAudits as selectVisibleAuditsHelper,
	toggleAuditSelected as toggleAuditSelectedHelper,
} from '../auditSelection.ts';
import { auditCatalogHeadingId, auditCatalogListId } from '../auditsUtils.ts';
import {
	type CatalogSort,
	type CatalogSortKey,
	defaultCatalogSort,
	filterAndSortCatalog,
	nextCatalogSort,
} from '../catalogSort.ts';
import { AuditDefinitionEditor } from './AuditDefinitionEditor.tsx';
import { CatalogSelectionDialog } from './CatalogSelectionDialog.tsx';
import { CatalogTable } from './CatalogTable.tsx';
import { CatalogToolbar } from './CatalogToolbar.tsx';
import { LaunchTargetsCard } from './LaunchTargetsCard.tsx';
import { useCatalogAuditLauncher } from './useCatalogAuditLauncher.ts';
import { useCatalogFilters } from './useCatalogFilters.ts';
import { useCatalogMobileNavigation } from './useCatalogMobileNavigation.ts';

export function CatalogTab({ onJumpToMatrix }: { onJumpToMatrix: () => void }) {
	const manager = useAuditManager();
	const settings = useSettingsConfig();
	const updateSettings = useUpdateSettingsConfig();
	const save = useSaveAuditDefinition();
	const [selectedAudit, setSelectedAudit] = useState<null | string>(null);
	const [selectedAuditNames, setSelectedAuditNames] = useState<string[]>([]);
	const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>([]);
	const catalogFilters = useCatalogFilters();
	const [sort, setSort] = useState<CatalogSort>(defaultCatalogSort);
	const [launchTargetsOpen, setLaunchTargetsOpen] = useState(false);
	const [content, setContent] = useState('');
	const [selectionInitialized, setSelectionInitialized] = useState(false);
	// The first audit opens in the editor on load, but its row is tinted only once the user picks a
	// row, so the strongest selection signal on screen is never one nobody made (sweep P2).
	const [userPickedAudit, setUserPickedAudit] = useState(false);
	const definition = useAuditDefinition(selectedAudit);
	const [contentSource, setContentSource] = useState({
		audit: selectedAudit,
		data: definition.data,
	});

	const filteredDefinitions = filterAndSortCatalog(manager.data?.definitions ?? [], {
		enabledFilter: catalogFilters.enabledFilter,
		healthFilter: catalogFilters.healthFilter,
		query: catalogFilters.query.trim().toLowerCase(),
		sort,
	});

	const enabledDefinitionNames = new Set(
		(manager.data?.definitions ?? []).filter((item) => item.enabled).map((item) => item.name),
	);
	const visibleEnabledNames = filteredDefinitions
		.filter((item) => item.enabled)
		.map((item) => item.name);
	const selectedRunnableAuditNames = selectedAuditNames.filter((name) =>
		enabledDefinitionNames.has(name),
	);
	const { launch, runAudits } = useCatalogAuditLauncher({
		projectIds: selectedProjectIds,
		selectedAuditNames: selectedRunnableAuditNames,
	});
	const { allSelected: allVisibleAuditsSelected, someSelected: someVisibleAuditsSelected } =
		deriveVisibleSelection(visibleEnabledNames, selectedAuditNames);

	// Selection and editor content follow the catalog during render, not in effects after commit.
	// The first visible audit is selected once; a filter that hides the selection moves it to a sole
	// remaining match or clears it.
	const firstVisibleAudit = filteredDefinitions[0]?.name;
	if (!selectionInitialized && selectedAudit === null && firstVisibleAudit) {
		setSelectionInitialized(true);
		setSelectedAudit(firstVisibleAudit);
	}
	const selectionHidden =
		selectedAudit !== null && !filteredDefinitions.some((item) => item.name === selectedAudit);
	if (selectionHidden) {
		setSelectedAudit(filteredDefinitions.length === 1 ? (firstVisibleAudit ?? null) : null);
	}

	// Editor content is re-seeded whenever the selection or the loaded definition changes.
	if (contentSource.audit !== selectedAudit || contentSource.data !== definition.data) {
		setContentSource({ audit: selectedAudit, data: definition.data });
		const loaded =
			definition.data?.name === selectedAudit ? definition.data?.content : undefined;
		if (selectedAudit === null || loaded !== undefined) setContent(loaded ?? '');
	}

	// Audits that stop being enabled leave the batch selection.
	if (selectedAuditNames.some((name) => !enabledDefinitionNames.has(name))) {
		setSelectedAuditNames(selectedRunnableAuditNames);
	}

	const auditsEnabled = manager.data?.auditsEnabled ?? settings.data?.auditsEnabled ?? true;
	const selectedProjectCount = selectedProjectIds.length;
	const selectedProjectPath =
		selectedProjectCount === 1
			? manager.data?.projects.find((project) => project.id === selectedProjectIds[0])?.path
			: undefined;
	const activeDefinition = definition.data?.name === selectedAudit ? definition.data : undefined;
	const dirty = activeDefinition?.content !== undefined && content !== activeDefinition.content;
	const {
		cancelSelection,
		catalogRef,
		confirmSelection,
		pendingAudit,
		returnToCatalog,
		selectAudit,
		showEditor,
	} = useCatalogMobileNavigation({
		dirty,
		// Only a user's pick (or its confirmation over unsaved edits) reaches here; the first-load
		// selection above sets the audit directly and leaves the row untinted.
		onSelectAudit: (name) => {
			setUserPickedAudit(true);
			setSelectedAudit(name);
		},
		selectedAudit,
	});
	const runAllDisabledReason = !auditsEnabled
		? 'Audits are currently disabled. Enable audits to launch runs.'
		: selectedProjectCount === 0
			? 'Select at least one launch target above to enable run actions.'
			: launch.isPending
				? 'A launch is already in progress…'
				: undefined;
	const runSelectedDisabledReason =
		runAllDisabledReason ??
		(selectedRunnableAuditNames.length === 0
			? 'Select one or more enabled audits to run.'
			: undefined);

	function toggleProject(id: string) {
		setSelectedProjectIds((current) =>
			current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
		);
	}

	function toggleAuditSelected(name: string) {
		setSelectedAuditNames((current) =>
			toggleAuditSelectedHelper(current, name, enabledDefinitionNames),
		);
	}

	function selectVisibleAudits() {
		setSelectedAuditNames((current) => selectVisibleAuditsHelper(current, visibleEnabledNames));
	}

	function clearVisibleAudits() {
		setSelectedAuditNames((current) => clearVisibleAuditsHelper(current, visibleEnabledNames));
	}

	function toggleAuditsEnabled() {
		if (!settings.data) return;
		updateSettings.mutate(
			{ ...settings.data, auditsEnabled: !auditsEnabled },
			{
				onError: (error) =>
					toast.error(error instanceof Error ? error.message : 'Could not update audits'),
				onSuccess: () => {
					void manager.refetch();
					toast.success(!auditsEnabled ? 'Audits enabled' : 'Audits disabled');
				},
			},
		);
	}

	function saveDefinition() {
		if (!selectedAudit) return;
		save.mutate(
			{ content, name: selectedAudit },
			{
				onError: (error) =>
					toast.error(error instanceof Error ? error.message : 'Could not save audit'),
				onSuccess: () => toast.success('Audit definition saved'),
			},
		);
	}

	const definitions = manager.data?.definitions ?? [];

	if (manager.isLoading && definitions.length === 0) {
		return <SkeletonRows columns={5} count={8} label="Loading audits…" />;
	}

	if (manager.isError) {
		return (
			<ErrorState
				error={manager.error}
				message="Could not load audits."
				onRetry={() => void manager.refetch()}
			/>
		);
	}

	return (
		<div className="space-y-5">
			<CatalogToolbar
				auditsEnabled={auditsEnabled}
				enabledFilter={catalogFilters.enabledFilter}
				filteredCount={filteredDefinitions.length}
				healthFilter={catalogFilters.healthFilter}
				launchTargets={
					<LaunchTargetsCard
						onOpenChange={setLaunchTargetsOpen}
						onToggleProject={toggleProject}
						open={launchTargetsOpen}
						projects={manager.data?.projects ?? []}
						selectedProjectIds={selectedProjectIds}
					/>
				}
				onEnabledFilterChange={catalogFilters.setEnabledFilter}
				onHealthFilterChange={catalogFilters.setHealthFilter}
				onQueryChange={catalogFilters.setQuery}
				onReset={catalogFilters.reset}
				onRun={runAudits}
				onToggleAuditsEnabled={toggleAuditsEnabled}
				query={catalogFilters.query}
				runAllDisabledReason={runAllDisabledReason}
				runLaunchPending={launch.isPending}
				runSelectedDisabledReason={runSelectedDisabledReason}
				selectedAuditCount={selectedRunnableAuditNames.length}
				selectedProjectPath={selectedProjectPath}
				settingsReady={Boolean(settings.data)}
				totalCount={manager.data?.definitions.length ?? 0}
				updatePending={updateSettings.isPending}
			/>

			<div
				aria-labelledby={auditCatalogHeadingId}
				className={showEditor ? 'hidden xl:block' : undefined}
				id={auditCatalogListId}
				ref={catalogRef}
				role="region"
				tabIndex={-1}>
				{/* Three stacked cards, and the one carrying the data was the only one that never
				    said what it was — the editor even refers the reader back to "the catalog
				    above", which had no name on screen. Outside the p-0 table Card so the table
				    and the card list below xl share it, and it names the region itself now. */}
				<CardHeader
					className="mb-3 px-4"
					description="Every audit definition aidd can run, with its recent outcomes. Select a row to edit its definition below."
					id={auditCatalogHeadingId}
					title="Audit Catalog"
				/>
				<CatalogTable
					allSelected={allVisibleAuditsSelected}
					definitions={filteredDefinitions}
					filters={catalogFilters.register}
					highlightSelected={userPickedAudit}
					onClearAll={clearVisibleAudits}
					onJumpToMatrix={onJumpToMatrix}
					onSelect={selectAudit}
					onSelectAll={selectVisibleAudits}
					onSort={(key: CatalogSortKey) =>
						setSort((current) => nextCatalogSort(current, key))
					}
					onToggleSelected={toggleAuditSelected}
					selectedAudit={selectedAudit}
					selectedAuditNames={selectedAuditNames}
					someSelected={someVisibleAuditsSelected}
					sort={sort}
				/>
			</div>

			<div className={showEditor ? undefined : 'hidden xl:block'}>
				<AuditDefinitionEditor
					auditPath={activeDefinition?.path}
					content={activeDefinition ? content : ''}
					dirty={dirty}
					onContentChange={setContent}
					onReturnToCatalog={returnToCatalog}
					onSave={saveDefinition}
					savePending={save.isPending}
					selectedAudit={selectedAudit}
				/>
			</div>
			<CatalogSelectionDialog
				onCancel={cancelSelection}
				onConfirm={confirmSelection}
				pendingAudit={pendingAudit}
			/>
		</div>
	);
}
