// milestones-merge-to-target (plan r4, Roger #102369): a merge is delete's cascade-and-repair over
// the whole selection with one target, plus a shipped-version reconcile scoped to the merged
// records. Every move names where the record really was.

import type { Feature } from 'aidd-shared/metadata/features';

import { describe, expect, test } from 'bun:test';
import { roadmapSchema } from 'aidd-shared/metadata/roadmap';
import {
	MilestoneOperationError,
	planMilestoneMerge,
} from 'aidd-shared/metadata/roadmap-milestones';

function feature(id: string, extra: Partial<Feature> = {}): Feature {
	return { id, status: 'backlog', ...extra };
}

function completed(id: string, shippedVersion: string): Feature {
	return feature(id, { passes: true, shippedVersion, status: 'completed' });
}

const MILESTONES = {
	MVP: { priority: 1 },
	'v1.0': { priority: 2 },
	'v1.1': { description: 'patches', priority: 3 },
	'v2.0': { priority: 4 },
	'v3.0': { priority: 5 },
};

function roadmap(mappings: Record<string, string>) {
	return roadmapSchema.parse({
		features: Object.fromEntries(
			Object.entries(mappings).map(([id, milestone]) => [id, { milestone }]),
		),
		milestones: MILESTONES,
	});
}

function refusal(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		if (error instanceof MilestoneOperationError) return error.code;
		throw error;
	}
	return 'none';
}

describe('planMilestoneMerge', () => {
	test('merges two milestones into a third, keeping the order of the rest', () => {
		const plan = planMilestoneMerge(
			roadmap({ a: 'v1.0', b: 'v1.1', c: 'MVP' }),
			[feature('a'), feature('b'), feature('c')],
			['v1.1', 'v1.0'],
			'v3.0',
		);
		expect(plan.removedMilestones).toEqual(['v1.0', 'v1.1']);
		expect(Object.keys(plan.roadmap.milestones)).toEqual(['MVP', 'v2.0', 'v3.0']);
		expect(plan.roadmap.milestones['v2.0']?.priority).toBe(2);
		expect(plan.moves).toEqual([
			{ featureDirectory: 'a', from: 'v1.0', reason: 'delete-cascade', to: 'v3.0' },
			{ featureDirectory: 'b', from: 'v1.1', reason: 'delete-cascade', to: 'v3.0' },
		]);
		expect(plan.roadmap.features.c?.milestone).toBe('MVP');
	});

	test('an empty milestone is removed with no moves', () => {
		const plan = planMilestoneMerge(roadmap({ a: 'MVP' }), [feature('a')], ['v1.1'], 'v2.0');
		expect(plan.removedMilestones).toEqual(['v1.1']);
		expect(plan.moves).toEqual([]);
	});

	test('refuses a bad selection or target, naming the cause', () => {
		const map = roadmap({ a: 'v1.0' });
		const features = [feature('a')];
		expect(refusal(() => planMilestoneMerge(map, features, [], 'v2.0'))).toBe(
			'invalid_selection',
		);
		expect(refusal(() => planMilestoneMerge(map, features, ['v1.0', 'v1.0'], 'v2.0'))).toBe(
			'invalid_selection',
		);
		expect(refusal(() => planMilestoneMerge(map, features, ['nope'], 'v2.0'))).toBe(
			'unknown_milestone',
		);
		expect(refusal(() => planMilestoneMerge(map, features, ['v1.0'], 'v1.0'))).toBe(
			'unknown_target',
		);
		expect(refusal(() => planMilestoneMerge(map, features, ['v1.0'], 'nope'))).toBe(
			'unknown_target',
		);
		const every = Object.keys(MILESTONES);
		// Reachable whatever the target: the last-milestone check runs before the target's.
		expect(refusal(() => planMilestoneMerge(map, features, every, 'nope'))).toBe(
			'last_milestone',
		);
	});

	test('a merged completed record goes to its shipped version, from its real source', () => {
		const plan = planMilestoneMerge(
			roadmap({ shipped: 'v1.1' }),
			[completed('shipped', '1.0.3')],
			['v1.1'],
			'v3.0',
		);
		expect(plan.moves).toEqual([
			{ featureDirectory: 'shipped', from: 'v1.1', reason: 'shipped-version', to: 'v1.0' },
		]);
	});

	test('a completed record already misplaced elsewhere is left alone', () => {
		const plan = planMilestoneMerge(
			roadmap({ moved: 'v1.1', stray: 'v2.0' }),
			[feature('moved'), completed('stray', '1.0.1')],
			['v1.1'],
			'v3.0',
		);
		expect(plan.moves).toEqual([
			{ featureDirectory: 'moved', from: 'v1.1', reason: 'delete-cascade', to: 'v3.0' },
		]);
		expect(plan.roadmap.features.stray?.milestone).toBe('v2.0');
	});

	test('a roadmap-only mapping with no record moves with its milestone', () => {
		const plan = planMilestoneMerge(roadmap({ ghost: 'v1.1' }), [], ['v1.1'], 'v2.0');
		expect(plan.moves).toEqual([
			{ featureDirectory: 'ghost', from: 'v1.1', reason: 'delete-cascade', to: 'v2.0' },
		]);
	});

	test('a dependent in a surviving milestone is pushed later, from where it was', () => {
		const plan = planMilestoneMerge(
			roadmap({ base: 'v1.0', dependent: 'v2.0' }),
			[feature('base'), feature('dependent', { dependencies: ['base'] })],
			['v1.0'],
			'v3.0',
		);
		expect(plan.moves).toEqual([
			{ featureDirectory: 'base', from: 'v1.0', reason: 'delete-cascade', to: 'v3.0' },
			{ featureDirectory: 'dependent', from: 'v2.0', reason: 'dependency', to: 'v3.0' },
		]);
	});
});
