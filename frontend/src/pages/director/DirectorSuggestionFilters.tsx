import type { DirectorSuggestionRecord } from '../../api/types.ts';
import type { SegmentedControlOption } from '../../components/ui/segmented-control.tsx';

import { FilterToolbarReadout } from '../../components/shared/FilterToolbarReadout.tsx';
import { FieldRow } from '../../components/ui/field.tsx';
import { SegmentedControl } from '../../components/ui/segmented-control.tsx';
import { humanizeEnum } from '../../lib/formatters.ts';
import { ALL_SUGGESTIONS } from './directorDisclosure.ts';

// Changed by decision: remediation-20261105-director-design-sweep-p2.
// The filters sit inside the Suggestions card, so they take the in-card filter row the Feature
// Status card uses (labelled fields and FilterToolbarReadout) rather than FilterToolbar, which
// draws a card of its own. The count keeps its basis, the rows on screen out of the filtered list
// (director-workspace-polish #3), and now names its noun, so "Showing 10 of 22 suggestions" beside
// the header's "20 open" reads as two counts, not one count disagreeing with itself.
export function DirectorSuggestionFilters({
	displayedCount,
	onReset,
	onRiskFilterChange,
	onTaskFilterChange,
	riskFilter,
	suggestions,
	taskFilter,
	totalCount,
}: {
	displayedCount: number;
	onReset: () => void;
	onRiskFilterChange: (value: string) => void;
	onTaskFilterChange: (value: string) => void;
	riskFilter: string;
	suggestions: DirectorSuggestionRecord[];
	taskFilter: string;
	totalCount: number;
}) {
	const taskOptions: SegmentedControlOption<string>[] = [
		{ label: 'All types', value: ALL_SUGGESTIONS },
		...[...new Set(suggestions.map((suggestion) => suggestion.taskType))]
			.sort((left, right) => left.localeCompare(right))
			.map((taskType) => ({ label: humanizeEnum(taskType), value: taskType })),
	];
	const riskOptions: SegmentedControlOption<string>[] = [
		{ label: 'All risk', value: ALL_SUGGESTIONS },
		...['HIGH', 'MEDIUM', 'LOW']
			.filter((risk) => suggestions.some((suggestion) => suggestion.riskLevel === risk))
			.map((risk) => ({ label: humanizeEnum(risk), value: risk })),
	];

	return (
		<div className="@container mt-3 flex flex-wrap items-end gap-3">
			<FieldRow group label="Type">
				<SegmentedControl
					ariaLabel="Filter suggestions by task type"
					onChange={onTaskFilterChange}
					options={taskOptions}
					value={taskFilter}
				/>
			</FieldRow>
			<FieldRow group label="Risk">
				<SegmentedControl
					ariaLabel="Filter suggestions by risk level"
					onChange={onRiskFilterChange}
					options={riskOptions}
					value={riskFilter}
				/>
			</FieldRow>
			<FilterToolbarReadout
				filtered={displayedCount}
				hasFilters={taskFilter !== ALL_SUGGESTIONS || riskFilter !== ALL_SUGGESTIONS}
				noun="suggestions"
				onReset={onReset}
				total={totalCount}
			/>
		</div>
	);
}
