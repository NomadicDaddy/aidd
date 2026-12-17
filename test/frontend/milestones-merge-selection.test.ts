// milestones-merge-to-target: the merge request's copy, its review rule, and the target the merge
// bar picks before the operator chooses one.

import { describe, expect, test } from 'bun:test';

import type { ProjectMilestonePlan } from '../../frontend/src/api/types.ts';

import { defaultMergeTarget } from '../../frontend/src/pages/projects/detail/milestoneSelectionState.ts';
import {
	milestonePlanNeedsReview,
	type MilestoneRequest,
	milestoneRequestTitle,
	milestoneRequestVerb,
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
