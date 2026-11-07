import type { Feature } from 'aidd-shared/metadata/features';

import { afterEach, describe, expect, test } from 'bun:test';
import { roadmapSchema } from 'aidd-shared/metadata/roadmap';
import {
	milestoneForShippedVersion,
	reconcileShippedPlacement,
} from 'aidd-shared/metadata/roadmap-milestones';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { readReleasedVersion } from '../../backend/src/services/projectMetadata/versionHelpers.ts';
import { shippedMilestoneOverride } from '../../shared/src/metadata/roadmap-milestones/version-mapping.ts';
import { evaluateFeatureValidation } from '../../shared/src/metadata/store/validation.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// The fleet milestone rule (Phillip #39003): MVP, Deferred, vX.X and vX.X.X. Patch-named milestones
// are version bounds too, a version below every bound never pulls a placed feature into the first
// milestone, and a backfill stamps the newest tag, never package.json (#39045, #39082).

function completed(id: string, extra: Partial<Feature> = {}): Feature {
	return { id, passes: true, status: 'completed', ...extra };
}

const roots: string[] = [];
afterEach(async () => {
	for (const root of roots.splice(0)) await removeTempTree(root);
});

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
		expect(reconcileShippedPlacement(placed, [done], null).seedMoves).toEqual([]);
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
			expect(reconcileShippedPlacement(roadmap, [done], null).seedMoves).toEqual([]);
		}
	});

	test('still seeds a feature whose mapping names no milestone into the first one', () => {
		const broken = roadmapSchema.parse({ ...mvp, features: { orphan: { milestone: 'gone' } } });
		const { seedMoves } = reconcileShippedPlacement(
			broken,
			[completed('orphan', { shippedVersion: '0.6.9' })],
			null,
		);
		expect(seedMoves.map((move) => move.to)).toEqual(['MVP']);
	});
});

describe('readReleasedVersion', () => {
	async function repo(tag: null | string): Promise<string> {
		const root = await testTempDir('aidd-released-version-');
		roots.push(root);
		const git = (...args: string[]) => {
			const run = Bun.spawnSync(['git', '-C', root, ...args], { windowsHide: true });
			if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed`);
		};
		git('init', '-q');
		git('config', 'user.name', 'test');
		git('config', 'user.email', 'test@example.invalid');
		await writeFile(join(root, 'package.json'), '{"version":"3.8.0"}\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'init');
		if (tag !== null) git('tag', tag);
		return root;
	}

	test('reads the newest tag, not package.json', async () => {
		expect(await readReleasedVersion(await repo('v3.7.0'))).toBe('3.7.0');
	});

	test('is null with no release tag, so nothing is stamped', async () => {
		expect(await readReleasedVersion(await repo(null))).toBeNull();
	});
});

describe('milestone names outside the rule', () => {
	test('warn, and the four allowed forms do not', async () => {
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
		expect(named.map((warning) => warning.id)).toEqual(['Foundation']);
		expect(result.valid).toBe(true);
	});
});
