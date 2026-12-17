// Selection state for merging milestones, and the target a merge defaults to.

import { useState } from 'react';

/** The milestones ticked for a merge, in roadmap order. */
export interface MilestoneSelection {
	clear: () => void;
	selected: string[];
	setAll: (all: boolean) => void;
	toggle: (name: string) => void;
}

/**
 * Selection state for the milestones table. It is read through the current milestone names, so a
 * milestone that a merge, delete or rename removed is never still counted as selected.
 * @param names The milestones in roadmap order.
 * @returns The selection and its setters.
 */
export function useMilestoneSelection(names: string[]): MilestoneSelection {
	const [picked, setPicked] = useState<string[]>([]);
	// Prune names that left the roadmap (merged, deleted, renamed) so one re-created later under the
	// same name does not come back already selected. Adjusting state during render, guarded so it
	// settles in one pass, is React's pattern for state derived from changed props.
	const live = picked.filter((name) => names.includes(name));
	if (live.length !== picked.length) setPicked(live);
	return {
		clear: () => setPicked([]),
		selected: names.filter((name) => picked.includes(name)),
		setAll: (all) => setPicked(all ? names : []),
		toggle: (name) =>
			setPicked((current) =>
				current.includes(name)
					? current.filter((entry) => entry !== name)
					: [...current, name],
			),
	};
}

/**
 * The target a merge defaults to: the first unselected milestone after the last selected one, as a
 * delete hands its features to the next milestone, or else the nearest unselected one before.
 * @param names The milestones in roadmap order.
 * @param selected The selected milestones.
 * @returns The default target, or null when every milestone is selected.
 */
export function defaultMergeTarget(names: string[], selected: string[]): null | string {
	const last = Math.max(...selected.map((name) => names.indexOf(name)));
	const open = names.filter((name) => !selected.includes(name));
	return open.find((name) => names.indexOf(name) > last) ?? open.at(-1) ?? null;
}
