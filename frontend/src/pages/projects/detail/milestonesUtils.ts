import type {
	MilestoneCreateInput,
	MilestoneDeleteInput,
	MilestoneMove,
	MilestoneMoveReason,
	MilestoneUpdateInput,
	MilestoneWarningCode,
	ProjectMilestonePlan,
} from '../../../api/types.ts';

import { ApiError } from '../../../api/client.ts';

/**
 * A milestone mutation described independently of whether it is being previewed or applied. The
 * confirm step re-issues the very same request with `dryRun` cleared, so what the operator approved
 * and what runs cannot drift apart.
 */
export type MilestoneRequest =
	| { input: { milestones: string[]; targetMilestone: string }; kind: 'merge' }
	| { input: MilestoneCreateInput; kind: 'create' }
	| { input: MilestoneDeleteInput; kind: 'delete'; name: string }
	| { input: MilestoneUpdateInput; kind: 'update'; name: string }
	| { kind: 'reassign' };

function mergeTitle({
	milestones,
	targetMilestone,
}: {
	milestones: string[];
	targetMilestone: string;
}): string {
	return milestones.length === 1
		? `Merge milestone ${milestones[0] ?? ''} into ${targetMilestone}`
		: `Merge ${String(milestones.length)} milestones into ${targetMilestone}`;
}

export function milestoneRequestTitle(request: MilestoneRequest): string {
	switch (request.kind) {
		case 'create':
			return `Create milestone ${request.input.name}`;
		case 'delete':
			return `Delete milestone ${request.name}`;
		case 'merge':
			return mergeTitle(request.input);
		case 'reassign':
			return 'Auto-place features';
		case 'update':
			return `Edit milestone ${request.name}`;
	}
}

export function milestoneRequestVerb(request: MilestoneRequest): string {
	switch (request.kind) {
		case 'create':
			return 'created';
		case 'delete':
			return 'deleted';
		case 'merge':
			return 'merged';
		case 'reassign':
			return 'reassigned';
		case 'update':
			return 'updated';
	}
}

/**
 * Whether a previewed plan has to be confirmed before it is applied. Deletes and merges always do:
 * they are irreversible and re-home every feature their milestones held. Otherwise only consequences beyond the milestone
 * list itself force the stop: features changing milestone, warnings, or leftover violations. A pure
 * priority renumber is bookkeeping and would turn every reorder click into a two-step dialog.
 */
export function milestonePlanNeedsReview(
	plan: ProjectMilestonePlan,
	request: MilestoneRequest,
): boolean {
	if (request.kind === 'delete' || request.kind === 'merge') return true;
	return plan.moves.length > 0 || plan.warnings.length > 0 || plan.violations.length > 0;
}

const moveReasonLabels: Record<MilestoneMoveReason, string> = {
	'delete-cascade': 'milestone deleted',
	dependency: 'depends on later work',
	rename: 'milestone renamed',
	'shipped-version': 'placed by shipped version',
	unmapped: 'had no milestone',
};

export function moveReasonLabel(reason: MilestoneMoveReason): string {
	return moveReasonLabels[reason];
}

function hasStalePreviewCode(body: unknown): boolean {
	return (
		typeof body === 'object' && body !== null && 'code' in body && body.code === 'stale_preview'
	);
}

/**
 * Whether an apply was refused because its preview went stale (the roadmap, plan or a selected
 * milestone changed): the server marks that refusal `code: 'stale_preview'`, apart from a held
 * checkout or a run in flight, which share its 409.
 * @param request The request that was applied.
 * @param error What the apply threw.
 * @returns True when a fresh preview should replace the old one.
 */
export function isStaleMergePreview(request: MilestoneRequest, error: unknown): boolean {
	if (request.kind !== 'merge' || !(error instanceof ApiError)) return false;
	return error.status === 409 && hasStalePreviewCode(error.body);
}

/**
 * A move's reason as the plan dialog words it. A merge removes milestones through the same cascade
 * as a delete, so its moves say where they merged to rather than that a milestone was deleted.
 * @param move The planned move.
 * @param request The request the plan previews.
 * @returns The reason text.
 */
export function moveReasonText(move: MilestoneMove, request: MilestoneRequest): string {
	if (request.kind === 'merge' && move.reason === 'delete-cascade')
		return `merged into ${move.to}`;
	return moveReasonLabel(move.reason);
}

const warningLabels: Record<MilestoneWarningCode, string> = {
	dangling_dependency: 'Dependency not found',
	dependency_cycle: 'Dependency cycle',
	mvp_status_mismatch: 'Past the MVP boundary',
};

export function warningLabel(code: MilestoneWarningCode): string {
	return warningLabels[code];
}

export interface MilestoneMoveGroup {
	milestone: string;
	moves: MilestoneMove[];
}

/** Groups moves by destination so the dialog reads as "these features land here", not a flat list. */
export function groupMovesByTarget(moves: MilestoneMove[]): MilestoneMoveGroup[] {
	const groups = new Map<string, MilestoneMove[]>();
	for (const move of moves) {
		const existing = groups.get(move.to);
		if (existing) existing.push(move);
		else groups.set(move.to, [move]);
	}
	return [...groups.entries()].map(([milestone, grouped]) => ({
		milestone,
		moves: grouped.sort((a, b) => a.featureDirectory.localeCompare(b.featureDirectory)),
	}));
}

// Deferred members are out of the fraction, so the label says how many there are: without it a
// milestone holding only set-aside records would read as empty.
export function milestoneProgressLabel(completed: number, total: number, deferred: number): string {
	const progress = total === 0 ? 'No features' : `${completed}/${total} passing`;
	if (deferred === 0) return progress;
	return total === 0 ? `${deferred} deferred` : `${progress} · ${deferred} deferred`;
}
