import type { Feature, FeatureQuery } from 'aidd-shared/metadata/features';

import { describe, expect, test } from 'bun:test';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	captureConsolidationSnapshot,
	isConsolidationRun,
} from '../../cli/src/orchestrator/run/consolidation-guard.ts';
import { prepareWorktreeRun } from '../../cli/src/orchestrator/run/worktree-run-setup.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import {
	consolidationPlan,
	featurePath,
	OPEN,
	seedFindings,
} from './_helpers/consolidation-guard-fixture.ts';

// Which runs the consolidation guard holds, and the assumption it rests on. Nothing here starts an
// agent: each plan comes from the real argument parser and plan resolver.

const projectDir = join(tmpdir(), 'aidd-consolidation-guard-boundary');

describe('the consolidation guard arms only for a consolidate-features directive run', () => {
	test('a --skill consolidate-features run is directive mode and armed', () => {
		const plan = consolidationPlan(projectDir);
		expect(plan.mode).toBe('directive');
		expect(isConsolidationRun(plan)).toBe(true);
	});

	test('the same skill beside --audit runs the audit, so the guard stays off', async () => {
		const plan = consolidationPlan(projectDir, 3600, ['--audit', 'SECURITY']);
		// Mode selection puts the audit first while the skill id survives on the plan.
		expect([plan.mode, plan.prompt.skillId]).toEqual(['audit', 'consolidate-features']);
		expect(isConsolidationRun(plan)).toBe(false);
		const store = new FileAiddStore(projectDir);
		expect(await captureConsolidationSnapshot(plan, store)).toBeUndefined();
	});
});

/** A store whose listing reports an earlier, eligible version of one finding: what a listing taken
 * just before a concurrent write would hold. */
class StaleListingStore extends FileAiddStore {
	override async listFeatures(query?: FeatureQuery): Promise<Feature[]> {
		const features = await super.listFeatures(query);
		return features.map((feature) =>
			feature.id === OPEN ? { ...feature, passes: true, status: 'completed' } : feature,
		);
	}
}

const GHOST = 'remediation-ghost-finding';

/** A store whose listing still names a finding the read that follows will not find as a file. */
class GhostListingStore extends FileAiddStore {
	override async listFeatures(query?: FeatureQuery): Promise<Feature[]> {
		const ghost = { directory: GHOST, id: GHOST, passes: false, status: 'backlog' };
		return [...(await super.listFeatures(query)), ghost];
	}
}

describe('the start snapshot', () => {
	test('skips a finding that is gone by the time it is read', async () => {
		const root = await mkdtemp(join(tmpdir(), 'aidd-consolidation-guard-ghost-'));
		try {
			await seedFindings(new FileAiddStore(root));
			const plan = consolidationPlan(root);
			const state = await captureConsolidationSnapshot(plan, new GhostListingStore(root));
			expect(state?.findings.has(GHOST)).toBe(false);
			expect(state?.findings.has(OPEN)).toBe(true);
		} finally {
			await removeTempTree(root);
		}
	});

	test('stops on any other read error rather than skipping the finding', async () => {
		const root = await mkdtemp(join(tmpdir(), 'aidd-consolidation-guard-ghost-dir-'));
		try {
			await seedFindings(new FileAiddStore(root));
			// A directory where the record's file belongs: the read fails, but not as missing.
			await mkdir(featurePath(root, GHOST), { recursive: true });
			const plan = consolidationPlan(root);
			const snapshot = captureConsolidationSnapshot(plan, new GhostListingStore(root));
			await expect(snapshot).rejects.toThrow();
		} finally {
			await removeTempTree(root);
		}
	});

	test('holds a finding that does not load at the start as open', async () => {
		const root = await mkdtemp(join(tmpdir(), 'aidd-consolidation-guard-broken-'));
		try {
			await seedFindings(new FileAiddStore(root));
			await writeFile(featurePath(root, OPEN), '{"id": "half-written');
			const store = new FileAiddStore(root);
			const state = await captureConsolidationSnapshot(consolidationPlan(root), store);
			const finding = state?.findings.get(OPEN);
			expect([finding?.status, finding?.passes, finding?.unreadableAtStart]).toEqual([
				undefined,
				false,
				true,
			]);
		} finally {
			await removeTempTree(root);
		}
	});

	test('takes status and passes from the bytes it keeps, not from the listing', async () => {
		const root = await mkdtemp(join(tmpdir(), 'aidd-consolidation-guard-snapshot-'));
		try {
			await seedFindings(new FileAiddStore(root));
			const bytes = await readFile(featurePath(root, OPEN));
			const state = await captureConsolidationSnapshot(
				consolidationPlan(root),
				new StaleListingStore(root),
			);
			const finding = state?.findings.get(OPEN);
			expect(finding?.bytes).toEqual(bytes);
			// The bytes say open, so the finding stays protected whatever the listing said.
			expect([finding?.status, finding?.passes]).toEqual(['backlog', false]);
		} finally {
			await removeTempTree(root);
		}
	});

	test('holds a legacy finding whose JSON id is ordinary but whose directory is a finding', async () => {
		const root = await mkdtemp(join(tmpdir(), 'aidd-consolidation-guard-legacy-'));
		const directory = 'remediation-legacy-finding';
		try {
			const store = new FileAiddStore(root);
			await store.writeFeature({
				directory,
				id: 'legacy-cleanup',
				passes: false,
				status: 'backlog',
				title: 'Legacy finding',
			});
			const state = await captureConsolidationSnapshot(consolidationPlan(root), store);
			expect(state?.findings.get(directory)?.status).toBe('backlog');
		} finally {
			await removeTempTree(root);
		}
	});
});

describe('a consolidate-features run never gets a worktree', () => {
	test('even when one is requested, it runs in place', async () => {
		const root = await mkdtemp(join(tmpdir(), 'aidd-consolidation-guard-worktree-'));
		try {
			const plan = consolidationPlan(root);
			const context = await prepareWorktreeRun({
				launcherManaged: false,
				plan,
				requested: true,
				runId: 'consolidation-guard-boundary',
			});
			if (context !== null || plan.worktree !== undefined) {
				throw new Error(
					'A consolidate-features run now gets a worktree. The consolidation guard ' +
						'(cli/src/orchestrator/run/consolidation-guard.ts) assumes it runs in place: give ' +
						'it a worktree half first, with evidence that outlives the checkout and a check ' +
						'against the canonical copy for a finding reopened while the run folded it.',
				);
			}
		} finally {
			await removeTempTree(root);
		}
	});
});
