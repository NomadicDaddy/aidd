import { describe, expect, test } from 'bun:test';

import type { Feature } from '../../shared/src/metadata/features.ts';
import type { MilestoneMove, ProjectMilestonePlan } from '../../frontend/src/api/types.ts';

import {
	groupMovesByTarget,
	milestonePlanNeedsReview,
	milestoneProgressLabel,
	milestoneRequestTitle,
	milestoneRequestVerb,
	moveReasonLabel,
	moveReasonText,
	warningLabel,
} from '../../frontend/src/pages/projects/detail/milestonesUtils.ts';
import { roadmapSchema } from '../../shared/src/metadata/roadmap.ts';
import {
	planMilestoneDelete,
	planMilestoneMerge,
} from '../../shared/src/metadata/roadmap-milestones.ts';

function plan(overrides: Partial<ProjectMilestonePlan> = {}): ProjectMilestonePlan {
	return {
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
		...overrides,
	};
}

function move(featureDirectory: string, to: string): MilestoneMove {
	return { featureDirectory, from: 'MVP', reason: 'dependency', to };
}

describe('milestonePlanNeedsReview', () => {
	test('a delete always stops for confirmation, even when nothing moves', () => {
		expect(milestonePlanNeedsReview(plan(), { input: {}, kind: 'delete', name: 'v1.0' })).toBe(
			true,
		);
	});

	test('a plain reorder applies in one click', () => {
		expect(
			milestonePlanNeedsReview(plan(), {
				input: { position: 2 },
				kind: 'update',
				name: 'MVP',
			}),
		).toBe(false);
	});

	test('anything that moves a feature stops', () => {
		expect(
			milestonePlanNeedsReview(plan({ moves: [move('alpha', 'v1.0')] }), {
				kind: 'reassign',
			}),
		).toBe(true);
	});

	test('warnings and leftover violations stop even with no moves', () => {
		const warned = plan({
			warnings: [{ code: 'mvp_status_mismatch', detail: 'x', featureDirectory: 'alpha' }],
		});
		expect(milestonePlanNeedsReview(warned, { kind: 'reassign' })).toBe(true);
		const violating = plan({
			violations: [
				{
					dependency: 'beta',
					dependencyMilestone: 'v2.0',
					featureDirectory: 'alpha',
					featurePasses: false,
					milestone: 'MVP',
				},
			],
		});
		expect(milestonePlanNeedsReview(violating, { kind: 'reassign' })).toBe(true);
	});
});

describe('groupMovesByTarget', () => {
	test('groups by destination and sorts each group by directory', () => {
		expect(
			groupMovesByTarget([move('zeta', 'v1.0'), move('alpha', 'v2.0'), move('beta', 'v1.0')]),
		).toEqual([
			{
				milestone: 'v1.0',
				moves: [move('beta', 'v1.0'), move('zeta', 'v1.0')],
			},
			{ milestone: 'v2.0', moves: [move('alpha', 'v2.0')] },
		]);
	});

	test('no moves means no groups', () => {
		expect(groupMovesByTarget([])).toEqual([]);
	});
});

describe('the delete preview words a shipped-placement move', () => {
	// The plan dialog renders each move as `moveReasonText(move, request)`, grouped by destination.
	const map = roadmapSchema.parse({
		features: { open: { milestone: 'v2.0' }, shipped: { milestone: 'v2.0' } },
		milestones: { 'v1.0': { priority: 1 }, 'v2.0': { priority: 2 }, 'v3.0': { priority: 3 } },
	});
	const shipped: Feature = {
		id: 'shipped',
		passes: true,
		shippedVersion: '1.0.2',
		status: 'completed',
	};
	const open: Feature = { id: 'open', status: 'backlog' };
	const request = { input: {}, kind: 'delete', name: 'v2.0' } as const;

	function rendered(features: Feature[]): string[] {
		return groupMovesByTarget(planMilestoneDelete(map, features, 'v2.0').moves).flatMap(
			(group) =>
				group.moves.map(
					(entry) =>
						`${entry.featureDirectory} → ${group.milestone} (${moveReasonText(entry, request)})`,
				),
		);
	}

	test('a moved, completed record shipped earlier shows its own reason', () => {
		expect(rendered([shipped, open])).toEqual([
			'open → v3.0 (milestone deleted)',
			'shipped → v1.0 (placed by shipped version)',
		]);
	});

	test('a delete with no completed moved records shows only the cascade', () => {
		expect(rendered([{ ...shipped, passes: false, status: 'in_progress' }, open])).toEqual([
			'open → v3.0 (milestone deleted)',
			'shipped → v3.0 (milestone deleted)',
		]);
	});
});

describe('the preview names the feature each warning is about', () => {
	// remediation-20261217-milestone-plan-dialog-inset, criterion 4: three backlog features merged
	// past MVP get word-for-word identical details, so only the feature id the dialog now leads each
	// warning row with tells them apart. MVP itself stays: merged away, nothing is past it.
	test('a merge of three backlog features past MVP gives three distinct lines', () => {
		const map = roadmapSchema.parse({
			features: {
				alpha: { milestone: 'v1.0' },
				beta: { milestone: 'v1.0' },
				gamma: { milestone: 'v1.1' },
			},
			milestones: {
				MVP: { priority: 1 },
				'v1.0': { priority: 2 },
				'v1.1': { priority: 3 },
				'v2.0': { priority: 4 },
			},
		});
		const backlog = (id: string): Feature => ({ id, status: 'backlog' });
		const plan = planMilestoneMerge(
			map,
			['alpha', 'beta', 'gamma'].map(backlog),
			['v1.0', 'v1.1'],
			'v2.0',
		);
		const statusWarnings = plan.warnings.filter(
			(entry) => entry.code === 'mvp_status_mismatch',
		);

		expect(new Set(statusWarnings.map((entry) => entry.detail)).size).toBe(1);
		const lines = statusWarnings.map(
			(entry) => `${entry.featureDirectory}: ${warningLabel(entry.code)} — ${entry.detail}`,
		);
		expect(lines).toHaveLength(3);
		expect(new Set(lines).size).toBe(3);
		expect(statusWarnings.map((entry) => entry.featureDirectory)).toEqual([
			'alpha',
			'beta',
			'gamma',
		]);
	});
});

describe('request copy', () => {
	test('titles name the milestone the operator is acting on', () => {
		expect(milestoneRequestTitle({ input: { name: 'v3.0' }, kind: 'create' })).toBe(
			'Create milestone v3.0',
		);
		expect(milestoneRequestTitle({ input: {}, kind: 'delete', name: 'v1.0' })).toBe(
			'Delete milestone v1.0',
		);
		expect(milestoneRequestTitle({ kind: 'reassign' })).toBe('Auto-place features');
	});

	test('verbs read as a completed action in the settle toast', () => {
		expect(milestoneRequestVerb({ kind: 'reassign' })).toBe('reassigned');
		expect(milestoneRequestVerb({ input: {}, kind: 'update', name: 'MVP' })).toBe('updated');
	});

	test('every move reason and warning code has operator-facing copy', () => {
		for (const reason of [
			'delete-cascade',
			'dependency',
			'rename',
			'shipped-version',
			'unmapped',
		] as const) {
			expect(moveReasonLabel(reason)).not.toBe('');
		}
		for (const code of [
			'dangling_dependency',
			'dependency_cycle',
			'mvp_status_mismatch',
		] as const) {
			expect(warningLabel(code)).not.toBe('');
		}
	});
});

describe('milestoneProgressLabel', () => {
	test('an empty milestone says so rather than reading 0/0', () => {
		expect(milestoneProgressLabel(0, 0, 0)).toBe('No features');
		expect(milestoneProgressLabel(2, 5, 0)).toBe('2/5 passing');
	});

	test('deferred members are counted beside the fraction, never inside it', () => {
		expect(milestoneProgressLabel(2, 5, 3)).toBe('2/5 passing · 3 deferred');
		// Only set-aside records: not empty, and not 0 of anything.
		expect(milestoneProgressLabel(0, 0, 1)).toBe('1 deferred');
	});
});
