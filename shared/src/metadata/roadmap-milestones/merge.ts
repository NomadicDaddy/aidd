import type { Feature } from '../features.ts';
import type { Roadmap } from '../roadmap.ts';
import type { MilestoneMove, MilestonePlan } from './types.ts';

import { orderedMilestoneNames } from '../roadmap.ts';
import {
	applyOrder,
	assertKnownMilestone,
	assertKnownMilestoneTarget,
	MilestoneOperationError,
} from './operations.ts';
import { repairPlacement } from './placement.ts';
import { reconcileShippedPlacement, withFeatureMilestone } from './version-mapping.ts';

/** A merge plan names the milestones it removes, so the preview shows them from the plan itself. */
export interface MilestoneMergePlan extends MilestonePlan {
	removedMilestones: string[];
}

function assertSelection(roadmap: Roadmap, selected: string[]): Set<string> {
	const unique = new Set(selected);
	if (selected.length === 0 || unique.size !== selected.length) {
		throw new MilestoneOperationError(
			'invalid_selection',
			'Select one or more milestones to merge, each once',
		);
	}
	for (const name of selected) assertKnownMilestone(roadmap, name);
	return unique;
}

function assertTarget(order: string[], selection: Set<string>, target: string): void {
	// Checked before the target so the refusal is reachable: with every milestone selected there is
	// no milestone left to receive the records, whatever target was named.
	if (order.every((name) => selection.has(name))) {
		throw new MilestoneOperationError(
			'last_milestone',
			'Keep at least one milestone to merge into: every milestone is selected',
		);
	}
	if (selection.has(target)) {
		throw new MilestoneOperationError(
			'unknown_target',
			`The target milestone ${target} is one of the milestones being merged`,
		);
	}
}

/**
 * Shipped-version destinations for the merged records only. They are worked out on a roadmap where
 * the merged records already sit in the target, because that is where the merge would put them,
 * but each seed keeps the record's real source as `from`. Completed records misplaced elsewhere are
 * not the merge's business (Morticia #102359, Roger #102362).
 */
function shippedSeeds(
	survivors: Roadmap,
	features: Feature[],
	cascade: Map<string, MilestoneMove>,
	target: string,
): MilestoneMove[] {
	let remapped = survivors;
	for (const directory of cascade.keys()) {
		remapped = withFeatureMilestone(remapped, directory, target);
	}
	return reconcileShippedPlacement(remapped, features).flatMap((move) => {
		const source = cascade.get(move.featureDirectory);
		return source === undefined ? [] : [{ ...move, from: source.from }];
	});
}

/**
 * Merge several milestones into one: delete's cascade-and-repair applied to the whole selection with
 * one shared target, plus a shipped-version reconcile scoped to the merged records, since delete
 * alone never reconciles shipped placement. Placement is repaired against the original mappings over
 * the surviving milestones, so every move's `from` is where the record really was: a removed
 * milestone for a merged record, a surviving one for a dependent the repair pushes later.
 */
export function planMilestoneMerge(
	roadmap: Roadmap,
	features: Feature[],
	selected: string[],
	target: string,
): MilestoneMergePlan {
	const selection = assertSelection(roadmap, selected);
	const order = orderedMilestoneNames(roadmap);
	assertTarget(order, selection, target);
	assertKnownMilestoneTarget(roadmap, target);

	const remaining = order.filter((name) => !selection.has(name));
	const kept = Object.fromEntries(
		Object.entries(roadmap.milestones).filter(([name]) => !selection.has(name)),
	);
	const survivors: Roadmap = { ...roadmap, milestones: applyOrder(kept, remaining) };

	const cascade = new Map<string, MilestoneMove>();
	for (const [featureDirectory, entry] of Object.entries(roadmap.features)) {
		const from = entry.milestone;
		if (from === undefined || !selection.has(from)) continue;
		cascade.set(featureDirectory, {
			featureDirectory,
			from,
			reason: 'delete-cascade',
			to: target,
		});
	}
	const seeds = new Map(cascade);
	for (const move of shippedSeeds(survivors, features, cascade, target)) {
		seeds.set(move.featureDirectory, move);
	}
	return {
		...repairPlacement(survivors, features, [...seeds.values()]),
		removedMilestones: order.filter((name) => selection.has(name)),
	};
}
