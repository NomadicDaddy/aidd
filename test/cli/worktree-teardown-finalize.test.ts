import type { Feature } from 'aidd-shared/metadata/features';
import type { RunPlan } from 'aidd-shared/plan/types';

import { FileAiddStore } from 'aidd-shared/metadata/store';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { holdCheckout, type RetakeCheckout } from '../../cli/src/checkout-lease.ts';
import {
	prepareWorktreeRun,
	worktreeOrchestratorDeps,
} from '../../cli/src/orchestrator/run/worktree-run-setup.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';

// A failed coding run with uncommitted source, finalized end to end: the work is kept, and the
// pointer reaches the run's open record while the checkout lease is still held, without changing
// its status. A record edited between the pointer's read and its write is named for the ledger.

const FAILED = 1;
const roots: string[] = [];

function git(cwd: string, ...args: string[]): string {
	const result = Bun.spawnSync(['git', '-C', cwd, ...args], { stderr: 'pipe', stdout: 'pipe' });
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout).trim();
}

async function failedRunWithWork(runId: string) {
	const root = await testTempDir('aidd-teardown-finalize-');
	roots.push(root);
	git(root, 'init');
	git(root, 'config', 'user.email', 'test@example.com');
	git(root, 'config', 'user.name', 'aidd test');
	await mkdir(join(root, '.aidd', 'features', 'rec-1'), { recursive: true });
	const record: Feature = { id: 'rec-1', passes: false, status: 'in_progress', title: 'Rec' };
	await writeFile(
		join(root, '.aidd', 'features', 'rec-1', 'feature.json'),
		JSON.stringify(record),
	);
	await writeFile(join(root, '.gitignore'), '.aidd/\n');
	await writeFile(join(root, 'README.md'), '# Fixture\n');
	git(root, 'add', '.gitignore', 'README.md');
	git(root, 'commit', '-m', 'base');
	const plan = { mode: 'coding', projectDir: root } as RunPlan;
	const context = await prepareWorktreeRun({
		launcherManaged: false,
		plan,
		requested: true,
		runId,
		webDataDir: join(root, 'data'),
	});
	if (!context || !plan.worktree) throw new Error('worktree setup failed');
	await writeFile(join(plan.worktree.dir, 'README.md'), '# Fixture, edited by the run\n');
	return { context, plan, root };
}

afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => removeTempTree(root)));
});

describe('a finished run points its open records at the work it kept', () => {
	test('the pointer is written while the lease is held, and status is unchanged', async () => {
		const { context, plan, root } = await failedRunWithWork('kept1');
		const order: string[] = [];
		const retake: RetakeCheckout = async () => {
			const release = await holdCheckout({
				directiveReadonly: false,
				mode: 'coding',
				projectDir: root,
				runId: 'kept1',
				waitMs: 0,
			});
			order.push('acquire');
			return (
				release &&
				(async () => {
					order.push('release');
					await release();
				})
			);
		};
		const store = new FileAiddStore(root);
		const writeFeature = store.writeFeature.bind(store);
		store.writeFeature = async (feature) => {
			order.push(`write ${feature.id}`);
			await writeFeature(feature);
		};
		const deps = worktreeOrchestratorDeps(plan, context, store, async () => false, retake);
		const finalized = await deps.finalizeWorktree?.(FAILED, undefined, [], ['rec-1']);
		expect(order).toEqual(['acquire', 'write rec-1', 'release']);
		expect(finalized?.teardown).toMatchObject({ kind: 'removed' });
		expect(finalized?.teardown?.kept?.ref).toBe('refs/aidd/kept/kept1');
		const saved = JSON.parse(
			await readFile(join(root, '.aidd', 'features', 'rec-1', 'feature.json'), 'utf8'),
		) as Feature;
		expect(saved.status).toBe('in_progress');
		expect(saved.blockingContext).toMatchObject({ kept: { ref: 'refs/aidd/kept/kept1' } });
		expect(finalized?.keptPointerUnwritten).toBeUndefined();
	});

	test('a record edited between the read and the write is named for the ledger instead', async () => {
		const { context, plan, root } = await failedRunWithWork('kept2');
		const store = new FileAiddStore(root);
		const readFeature = store.readFeature.bind(store);
		let reads = 0;
		store.readFeature = async (id) => {
			const feature = await readFeature(id);
			reads += 1;
			return reads === 2 ? { ...feature, title: 'edited meanwhile' } : feature;
		};
		const deps = worktreeOrchestratorDeps(
			plan,
			context,
			store,
			async () => false,
			async () =>
				holdCheckout({
					directiveReadonly: false,
					mode: 'coding',
					projectDir: root,
					runId: 'kept2',
					waitMs: 0,
				}),
		);
		const finalized = await deps.finalizeWorktree?.(FAILED, undefined, [], ['rec-1']);
		expect(finalized?.keptPointerUnwritten).toEqual(['rec-1']);
		const saved = JSON.parse(
			await readFile(join(root, '.aidd', 'features', 'rec-1', 'feature.json'), 'utf8'),
		) as Feature;
		expect(saved.blockingContext).toBeUndefined();
	});
});
