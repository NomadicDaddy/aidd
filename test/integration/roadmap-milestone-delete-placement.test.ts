// remediation-20261217-milestone-delete-reconciles-shipped-placement: a delete moves its records to
// the target with the cascade, and a moved, completed record goes to the surviving milestone whose
// range holds its shipped version when that is earlier, as a merge does. Records the delete does not
// move are left as they are.

import type { Feature } from 'aidd-shared/metadata/features';

import { describe, expect, test } from 'bun:test';
import { roadmapSchema } from 'aidd-shared/metadata/roadmap';
import { planMilestoneDelete } from 'aidd-shared/metadata/roadmap-milestones';

function feature(id: string, extra: Partial<Feature> = {}): Feature {
	return { id, status: 'backlog', ...extra };
}

function completed(id: string, shippedVersion?: string): Feature {
	return feature(id, {
		passes: true,
		status: 'completed',
		...(shippedVersion === undefined ? {} : { shippedVersion }),
	});
}

const MILESTONES = {
	MVP: { priority: 1 },
	'v1.0': { priority: 2 },
	'v2.0': { priority: 3 },
	'v3.0': { priority: 4 },
};

function roadmap(mappings: Record<string, string>) {
	return roadmapSchema.parse({
		features: Object.fromEntries(
			Object.entries(mappings).map(([id, milestone]) => [id, { milestone }]),
		),
		milestones: MILESTONES,
	});
}

describe('planMilestoneDelete reconciles shipped placement for the records it moves', () => {
	test('a moved, completed record shipped in an earlier milestone goes there', () => {
		const plan = planMilestoneDelete(
			roadmap({ shipped: 'v2.0' }),
			[completed('shipped', '1.0.3')],
			'v2.0',
		);
		expect(plan.moves).toEqual([
			{ featureDirectory: 'shipped', from: 'v2.0', reason: 'shipped-version', to: 'v1.0' },
		]);
		expect(plan.roadmap.features.shipped?.milestone).toBe('v1.0');
	});

	// The deleted milestone's own releases fall to the surviving milestone whose range holds them,
	// the one before it, as a merge or Auto-place would place them afterwards (Morticia #104203).
	test("one shipped in the deleted milestone's own line goes to the milestone before it", () => {
		const plan = planMilestoneDelete(
			roadmap({ own: 'v2.0' }),
			[completed('own', '2.0.1')],
			'v2.0',
		);
		expect(plan.moves).toEqual([
			{ featureDirectory: 'own', from: 'v2.0', reason: 'shipped-version', to: 'v1.0' },
		]);
	});

	test("one shipped in the target's line stays at the target", () => {
		const plan = planMilestoneDelete(
			roadmap({ current: 'v2.0' }),
			[completed('current', '3.0.1')],
			'v2.0',
		);
		expect(plan.moves).toEqual([
			{ featureDirectory: 'current', from: 'v2.0', reason: 'delete-cascade', to: 'v3.0' },
		]);
	});

	test('one with no shippedVersion stays at the target', () => {
		const plan = planMilestoneDelete(
			roadmap({ unstamped: 'v2.0' }),
			[completed('unstamped')],
			'v2.0',
		);
		expect(plan.moves).toEqual([
			{ featureDirectory: 'unstamped', from: 'v2.0', reason: 'delete-cascade', to: 'v3.0' },
		]);
	});

	test('a completed record the delete does not move is left where it is', () => {
		const plan = planMilestoneDelete(
			roadmap({ moved: 'v2.0', stray: 'v3.0' }),
			[feature('moved'), completed('stray', '1.0.1')],
			'v2.0',
		);
		expect(plan.moves).toEqual([
			{ featureDirectory: 'moved', from: 'v2.0', reason: 'delete-cascade', to: 'v3.0' },
		]);
		expect(plan.roadmap.features.stray?.milestone).toBe('v3.0');
	});

	test('a delete with no completed moved records plans exactly the cascade', () => {
		const plan = planMilestoneDelete(
			roadmap({ a: 'v2.0', b: 'v2.0', kept: 'v1.0' }),
			[feature('a'), feature('b', { status: 'in_progress' }), completed('kept', '1.0.0')],
			'v2.0',
			{ targetMilestone: 'v1.0' },
		);
		expect(plan.moves).toEqual([
			{ featureDirectory: 'a', from: 'v2.0', reason: 'delete-cascade', to: 'v1.0' },
			{ featureDirectory: 'b', from: 'v2.0', reason: 'delete-cascade', to: 'v1.0' },
		]);
		expect(Object.keys(plan.roadmap.milestones)).toEqual(['MVP', 'v1.0', 'v3.0']);
	});
});
