import { default as Merge } from 'lucide-react/dist/esm/icons/merge';
import { useState } from 'react';

import { Button } from '../../../components/ui/button.tsx';
import { Checkbox } from '../../../components/ui/checkbox.tsx';
import { selectClass } from '../../../lib/formStyles.ts';
import { touchTargetBoxClass, touchTargetRowClass } from '../../../lib/touchTarget.ts';
import { defaultMergeTarget, type MilestoneSelection } from './milestoneSelectionState.ts';

export function MilestoneSelectAll({
	busy,
	names,
	selection,
}: {
	busy: boolean;
	names: string[];
	selection: MilestoneSelection;
}) {
	const all = names.length > 0 && selection.selected.length === names.length;
	return (
		<Checkbox
			aria-label="Select all milestones"
			checked={all}
			disabled={busy || names.length === 0}
			indeterminate={selection.selected.length > 0 && !all}
			onChange={() => selection.setAll(!all)}
		/>
	);
}

/**
 * A row's checkbox. `touch` wraps it in a label carrying the 44px box idiom for the phone cards;
 * the padding has to sit on the label, since Chrome drops a native checkbox's own padding.
 */
export function MilestoneRowCheckbox({
	busy,
	name,
	selection,
	touch = false,
}: {
	busy: boolean;
	name: string;
	selection: MilestoneSelection;
	touch?: boolean;
}) {
	const box = (
		<Checkbox
			aria-label={`Select ${name}`}
			checked={selection.selected.includes(name)}
			disabled={busy}
			onChange={() => selection.toggle(name)}
		/>
	);
	if (!touch) return box;
	// The box idiom’s -m-3.5 cancels mr-2 below sm; -mr-1.5 keeps the 8px gap to the name there.
	return (
		<label className={`mr-2 align-middle ${touchTargetBoxClass} max-sm:-mr-1.5`}>{box}</label>
	);
}

/** The target picker: only milestones outside the selection, or the reason there is none. */
function MergeTargetPicker({
	busy,
	onChange,
	target,
	targets,
}: {
	busy: boolean;
	onChange: (target: string) => void;
	target: null | string;
	targets: string[];
}) {
	if (target === null) {
		return (
			<span className="text-muted-foreground">
				Keep at least one milestone to merge into.
			</span>
		);
	}
	return (
		<label className="flex items-center gap-2 text-muted-foreground">
			Merge into
			<select
				className={selectClass}
				disabled={busy}
				onChange={(event) => onChange(event.target.value)}
				value={target}>
				{targets.map((name) => (
					<option key={name} value={name}>
						{name}
					</option>
				))}
			</select>
		</label>
	);
}

/** What a non-empty selection offers: its count, the target, and Merge or Clear. */
function MergeActions({
	busy,
	names,
	onClear,
	onMerge,
	selected,
	targets,
}: {
	busy: boolean;
	names: string[];
	onClear: () => void;
	onMerge: (input: { milestones: string[]; targetMilestone: string }) => void;
	selected: string[];
	targets: string[];
}) {
	const [chosen, setChosen] = useState<null | string>(null);
	const target =
		chosen !== null && targets.includes(chosen) ? chosen : defaultMergeTarget(names, selected);
	return (
		<>
			<span className="font-medium text-foreground">{selected.length} selected</span>
			<MergeTargetPicker busy={busy} onChange={setChosen} target={target} targets={targets} />
			<div className="flex gap-2">
				<Button
					disabled={busy || target === null}
					onClick={() =>
						target !== null &&
						onMerge({ milestones: selected, targetMilestone: target })
					}
					variant="primary">
					<Merge className="h-4 w-4" />
					Merge
				</Button>
				<Button disabled={busy} onClick={onClear}>
					Clear
				</Button>
			</div>
		</>
	);
}

/**
 * The strip above the milestones that turns a selection into a merge. The merge itself is
 * previewed in the plan dialog before anything is written.
 */
export function MilestoneMergeBar({
	busy,
	names,
	onMerge,
	selection,
}: {
	busy: boolean;
	names: string[];
	onMerge: (input: { milestones: string[]; targetMilestone: string }) => void;
	selection: MilestoneSelection;
}) {
	const { selected } = selection;
	return (
		<div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-4 py-3 text-sm">
			<label
				className={`flex items-center gap-2 text-muted-foreground lg:hidden ${touchTargetRowClass}`}>
				<MilestoneSelectAll busy={busy} names={names} selection={selection} />
				Select all
			</label>
			{selected.length === 0 ? (
				<span className="text-muted-foreground">
					Select milestones to merge them into another one.
				</span>
			) : (
				<MergeActions
					busy={busy}
					names={names}
					onClear={selection.clear}
					onMerge={onMerge}
					selected={selected}
					targets={names.filter((name) => !selected.includes(name))}
				/>
			)}
		</div>
	);
}
