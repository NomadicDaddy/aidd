import type { ReactNode } from 'react';

import type { SegmentedControlOption } from '../../ui/segmented-control.tsx';
import type { DiaryKindFilter, DiaryWindowFilter } from './diaryFilters.ts';

import { countActiveFilters } from '../../../lib/filterFields.ts';
import { FieldRow } from '../../ui/field.tsx';
import { SegmentedControl } from '../../ui/segmented-control.tsx';
import { FilterToolbar } from '../FilterToolbar.tsx';
import { DIARY_KINDS, diaryKindLabels, diaryWindowLabels } from './diaryFilters.ts';

// Both lists read their text from `diaryFilters`, which is where the empty state's filter readout
// reads it too. A control and the sentence naming what it did cannot disagree about wording.
const KIND_OPTIONS: readonly SegmentedControlOption<DiaryKindFilter>[] = DIARY_KINDS.map(
	(value) => ({ label: diaryKindLabels[value], value }),
);

const WINDOW_OPTIONS: readonly SegmentedControlOption<DiaryWindowFilter>[] = (
	['7d', '30d', 'all'] as const
).map((value) => ({
	label: value === 'all' ? 'All' : value,
	title: diaryWindowLabels[value],
	value,
}));

/**
 * The scope bar Telemetry established for this class of surface: kind on the left, time window on
 * the right, one Card above the content. The Diary is a fleet-wide five-kind feed across every
 * discovered project, and until this it had no way to isolate one of them.
 */
export function DiaryFilterBar({
	header,
	kind,
	onKindChange,
	onReset,
	onWindowChange,
	shown,
	timeWindow,
	total,
}: {
	header?: ReactNode;
	kind: DiaryKindFilter;
	onKindChange: (value: DiaryKindFilter) => void;
	/** Owned by the feed, so the toolbar and the empty state below it clear the same two values. */
	onReset: () => void;
	onWindowChange: (value: DiaryWindowFilter) => void;
	shown: number;
	timeWindow: DiaryWindowFilter;
	total: number;
}) {
	return (
		<div className="@container">
			<FilterToolbar
				activeFilterCount={countActiveFilters(timeWindow !== 'all')}
				columns="grid-cols-[minmax(0,1fr)_auto]"
				filtered={shown}
				hasFilters={kind !== 'all' || timeWindow !== 'all'}
				header={header}
				noun="loaded activities"
				onReset={onReset}
				primaryControlCount={2}
				readoutLabel="Showing"
				total={total}>
				{/* Changed by decision: remediation-20261105-diary-design-sweep-p2. Each control takes
				    the visible group caption TelemetryFilterToolbar gives its own, so the two
				    selected 'All' segments are told apart on screen, not only by their aria-label. */}
				<FieldRow className="min-w-0" group label="Event kind">
					<SegmentedControl
						ariaLabel="Event kind"
						onChange={onKindChange}
						options={KIND_OPTIONS}
						value={kind}
					/>
				</FieldRow>
				<FieldRow className="min-w-0" group label="Time window">
					<SegmentedControl
						ariaLabel="Time window"
						onChange={onWindowChange}
						options={WINDOW_OPTIONS}
						value={timeWindow}
					/>
				</FieldRow>
			</FilterToolbar>
		</div>
	);
}
