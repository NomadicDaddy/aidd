import type { Feature } from 'aidd-shared/metadata/features';

import { describe, expect, test } from 'bun:test';
import { roadmapSchema } from 'aidd-shared/metadata/roadmap';
import {
	milestoneForShippedVersion,
	reconcileShippedPlacement,
} from 'aidd-shared/metadata/roadmap-milestones';

import { shippedMilestoneOverride } from '../../shared/src/metadata/roadmap-milestones/version-mapping.ts';
import { evaluateFeatureValidation } from '../../shared/src/metadata/store/validation.ts';

// The fleet milestone rule (Phillip #39003; Deferred retired, #60460): MVP, vX.X and vX.X.X.
// Patch-named milestones are version bounds too, a version below every bound never pulls a placed feature into the first
// milestone, and aidd never backfills shippedVersion (#39045, #39082, Roger #39117).

function completed(id: string, extra: Partial<Feature> = {}): Feature {
	return { id, passes: true, status: 'completed', ...extra };
}

describe('vX.X.X milestones are version bounds', () => {
	const roadmap = roadmapSchema.parse({
		features: {},
		milestones: {
			'v1.0': { description: 'first', priority: 1 },
			'v1.1': { description: 'minor', priority: 2 },
			'v1.1.1': { description: 'patch', priority: 3 },
			'v1.1.2': { description: 'patch', priority: 4 },
		},
	});

	test('a patch release maps to its own milestone, and v1.1 is the bound 1.1.0', () => {
		expect(milestoneForShippedVersion(roadmap, '1.1.0')).toBe('v1.1');
		expect(milestoneForShippedVersion(roadmap, '1.1.1')).toBe('v1.1.1');
		expect(milestoneForShippedVersion(roadmap, '1.1.2')).toBe('v1.1.2');
		expect(milestoneForShippedVersion(roadmap, '1.1.9')).toBe('v1.1.2');
	});

	test('a feature shipped in 1.1.1 stays in v1.1.1 instead of being pulled back to v1.1', () => {
		const placed = roadmapSchema.parse({
			...roadmap,
			features: { fix: { milestone: 'v1.1.1' } },
		});
		const done = completed('fix', { shippedVersion: '1.1.1' });
		expect(shippedMilestoneOverride(placed, done)).toBeNull();
		expect(reconcileShippedPlacement(placed, [done])).toEqual([]);
	});
});

describe('a shipped version below every version bound', () => {
	// smokestack: an interim v0.7 ahead of v1.0, holding work shipped in 0.6.x in v1.0.
	const interim = roadmapSchema.parse({
		features: { shipped: { milestone: 'v1.0' } },
		milestones: {
			'v0.7': { description: 'next', priority: 1 },
			'v1.0': { description: 'line', priority: 2 },
		},
	});
	// g5: MVP first, a planned v1.0 second, holding post-MVP work shipped in 0.7.1.
	const mvp = roadmapSchema.parse({
		features: { shipped: { milestone: 'v1.0' } },
		milestones: {
			MVP: { description: 'core', priority: 1 },
			'v1.0': { description: 'planned', priority: 2 },
		},
	});

	test('leaves a feature that already has a valid milestone where it is', () => {
		for (const roadmap of [interim, mvp]) {
			const done = completed('shipped', { shippedVersion: '0.6.9' });
			expect(shippedMilestoneOverride(roadmap, done)).toBeNull();
			expect(reconcileShippedPlacement(roadmap, [done])).toEqual([]);
		}
	});

	test('still seeds a feature whose mapping names no milestone into the first one', () => {
		const broken = roadmapSchema.parse({ ...mvp, features: { orphan: { milestone: 'gone' } } });
		const seedMoves = reconcileShippedPlacement(broken, [
			completed('orphan', { shippedVersion: '0.6.9' }),
		]);
		expect(seedMoves.map((move) => move.to)).toEqual(['MVP']);
	});
});

describe('milestone names outside the rule', () => {
	test('warn, and the three allowed forms do not', async () => {
		const roadmap = roadmapSchema.parse({
			features: {},
			milestones: {
				Deferred: { description: 'd', priority: 5 },
				Foundation: { description: 'theme', priority: 4 },
				MVP: { description: 'm', priority: 1 },
				'v1.0': { description: 'v', priority: 2 },
				'v1.1.1': { description: 'p', priority: 3 },
			},
		});
		const result = await evaluateFeatureValidation([], async () => roadmap);
		const named = (result.warnings ?? []).filter(
			(warning) => warning.path === '.aidd/roadmap.json',
		);
		expect(named.map((warning) => warning.id)).toEqual(['Deferred', 'Foundation']);
		expect(result.valid).toBe(true);
	});

	test('a Deferred milestone, in any case, is named retired and says to use the deferred status', async () => {
		// Phillip #60460: the deferred status replaces the bucket, so its warning says what to do.
		const roadmap = roadmapSchema.parse({
			features: {},
			milestones: {
				deferred: { description: 'd', priority: 2 },
				'v1.0': { description: 'v', priority: 1 },
			},
		});
		const result = await evaluateFeatureValidation([], async () => roadmap);
		const [warning] = result.warnings ?? [];
		expect(warning?.id).toBe('deferred');
		expect(warning?.message).toContain('is retired (Phillip #60460)');
		expect(warning?.message).toContain('status deferred');
		expect(result.valid).toBe(true);
	});
});
