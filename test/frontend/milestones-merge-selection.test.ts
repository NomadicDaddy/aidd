// milestones-merge-to-target: the merge request's copy, its review rule, and the target the merge
// bar picks before the operator chooses one.

import { describe, expect, test } from 'bun:test';

import type { ProjectMilestonePlan } from '../../frontend/src/api/types.ts';

import { ApiError } from '../../frontend/src/api/client.ts';
import { defaultMergeTarget } from '../../frontend/src/pages/projects/detail/milestoneSelectionState.ts';
import {
	isStaleMergePreview,
	milestonePlanNeedsReview,
	type MilestoneRequest,
	milestoneRequestTitle,
	milestoneRequestVerb,
	moveReasonText,
} from '../../frontend/src/pages/projects/detail/milestonesUtils.ts';

const EMPTY_PLAN: ProjectMilestonePlan = {
	applied: false,
	moves: [],
	view: {
		activeMilestone: 'MVP',
		aheadOfVersion: [],
		gateBlocked: false,
		lifecycle: 'active',
		milestones: [],
		unmappedFeatureDirectories: [],
		violations: [],
	},
	violations: [],
	warnings: [],
};

function mergeOf(milestones: string[], targetMilestone: string): MilestoneRequest {
	return { input: { milestones, targetMilestone }, kind: 'merge' };
}

describe('the merge request', () => {
	test('always stops for confirmation, even when nothing moves', () => {
		expect(milestonePlanNeedsReview(EMPTY_PLAN, mergeOf(['v1.1'], 'v1.0'))).toBe(true);
	});

	test('its title names the selection and the target', () => {
		expect(milestoneRequestTitle(mergeOf(['v1.1'], 'v1.0'))).toBe(
			'Merge milestone v1.1 into v1.0',
		);
		expect(milestoneRequestTitle(mergeOf(['v1.0', 'v1.1'], 'v2.0'))).toBe(
			'Merge 2 milestones into v2.0',
		);
		expect(milestoneRequestVerb(mergeOf(['v1.1'], 'v1.0'))).toBe('merged');
	});

	test('its cascade moves say where they merged to, not that a milestone was deleted', () => {
		const move = {
			featureDirectory: 'alpha',
			from: 'v1.1',
			reason: 'delete-cascade' as const,
			to: 'v1.0',
		};
		expect(moveReasonText(move, mergeOf(['v1.1'], 'v1.0'))).toBe('merged into v1.0');
		expect(moveReasonText(move, { input: {}, kind: 'delete', name: 'v1.1' })).toBe(
			'milestone deleted',
		);
		expect(
			moveReasonText({ ...move, reason: 'dependency' }, mergeOf(['v1.1'], 'v1.0')),
		).not.toBe('merged into v1.0');
	});
});

describe('isStaleMergePreview', () => {
	const merge = mergeOf(['v1.1'], 'v1.0');

	test('only a 409 marked stale_preview on a merge re-previews', () => {
		const stale = new ApiError('stale', 409, { code: 'stale_preview', error: 'stale' });
		expect(isStaleMergePreview(merge, stale)).toBe(true);
		expect(isStaleMergePreview({ kind: 'reassign' }, stale)).toBe(false);
	});

	test('a held checkout or a run in flight does not reopen the preview', () => {
		const busy = new ApiError('busy', 409, { error: "The project's checkout is in use" });
		expect(isStaleMergePreview(merge, busy)).toBe(false);
		expect(isStaleMergePreview(merge, new Error('network'))).toBe(false);
	});
});

describe('defaultMergeTarget', () => {
	const names = ['MVP', 'v1.0', 'v1.1', 'v2.0'];

	test('is the first unselected milestone after the last selected one', () => {
		expect(defaultMergeTarget(names, ['v1.0', 'v1.1'])).toBe('v2.0');
		expect(defaultMergeTarget(names, ['MVP', 'v1.1'])).toBe('v2.0');
		expect(defaultMergeTarget(names, ['MVP'])).toBe('v1.0');
	});

	test('falls back to the nearest unselected milestone before the selection', () => {
		expect(defaultMergeTarget(names, ['v1.1', 'v2.0'])).toBe('v1.0');
	});

	test('is null when every milestone is selected', () => {
		expect(defaultMergeTarget(names, names)).toBeNull();
	});
});
