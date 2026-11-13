import type { RunPlan } from 'aidd-shared/plan/types';

import { FileAiddStore } from 'aidd-shared/metadata/store';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { holdCheckout, type RetakeCheckout } from '../../cli/src/checkout-lease.ts';
import { removeRunWorktree } from '../../cli/src/orchestrator/run/worktree-manager.ts';
import {
	prepareWorktreeRun,
	rollbackWorktreeRun,
	worktreeOrchestratorDeps,
} from '../../cli/src/orchestrator/run/worktree-run-setup.ts';
import {
	acquireCheckoutLease,
	checkoutMayBeHeld,
} from '../../shared/src/metadata/checkout-leases.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';

// A coding worktree run gives the project's checkout lease back after setup, then writes to the
// project again when it finishes: evidence, the merge-back and the metadata write-back. Without the
// lease, a live-tree writer that started meanwhile ran beside those writes (Roger #46102).

const roots: string[] = [];

function git(cwd: string, ...args: string[]): string {
	const result = Bun.spawnSync(['git', '-C', cwd, ...args], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout).trim();
}

async function worktreeRun(runId: string) {
	const root = await testTempDir('aidd-finalize-lease-');
	roots.push(root);
	git(root, 'init');
	git(root, 'config', 'user.email', 'test@example.com');
	git(root, 'config', 'user.name', 'aidd test');
	await mkdir(join(root, '.aidd'), { recursive: true });
	await writeFile(join(root, '.aidd', 'spec.md'), '# Spec\n');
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
	const retake: RetakeCheckout = () =>
		holdCheckout({
			directiveReadonly: false,
			mode: 'coding',
			projectDir: root,
			runId,
			waitMs: 0,
		});
	return { context, plan, retake, root, worktree: plan.worktree };
}

async function liveWriter(root: string) {
	const lease = await acquireCheckoutLease({
		executionDir: root,
		pid: process.pid,
		runId: 'live-writer',
	});
	if (!lease.acquired) throw new Error('the live writer should hold the checkout');
	return lease;
}

afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => removeTempTree(root)));
});

describe('a worktree run takes the checkout again for its canonical writes', () => {
	test('while another writer holds it, the merge is withheld and the worktree kept', async () => {
		const { context, plan, retake, root, worktree } = await worktreeRun('held');
		await writeFile(join(worktree.dir, 'feature.txt'), 'work\n');
		git(worktree.dir, 'add', 'feature.txt');
		git(worktree.dir, 'commit', '-m', 'run work');
		const head = git(root, 'rev-parse', 'HEAD');
		const writer = await liveWriter(root);
		const deps = worktreeOrchestratorDeps(
			plan,
			context,
			new FileAiddStore(root),
			async () => false,
			retake,
		);
		expect(await deps.finalizeWorktree?.(orchestratorExitCodes.success)).toEqual({
			checkoutUnheld: true,
			evidenceFiles: 0,
			mergeStatus: 'withheld',
			overrideExitCode: orchestratorExitCodes.mergeConflictParked,
		});
		expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
		expect(existsSync(worktree.dir)).toBe(true);
		await writer.release();
		await removeRunWorktree(root, worktree);
	});

	test('a coding finalize given no way to take the lease parks instead of writing', async () => {
		const { context, plan, root, worktree } = await worktreeRun('unwired');
		const head = git(root, 'rev-parse', 'HEAD');
		const deps = worktreeOrchestratorDeps(
			plan,
			context,
			new FileAiddStore(root),
			async () => false,
		);
		expect((await deps.finalizeWorktree?.(orchestratorExitCodes.success))?.mergeStatus).toBe(
			'withheld',
		);
		expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
		expect(existsSync(worktree.dir)).toBe(true);
		await removeRunWorktree(root, worktree);
	});

	test('once free, it finalizes holding the checkout and gives it back', async () => {
		const { context, plan, root } = await worktreeRun('free');
		let heldDuring = false;
		const retake: RetakeCheckout = async () => {
			const release = await holdCheckout({
				directiveReadonly: false,
				mode: 'coding',
				projectDir: root,
				runId: 'free',
				waitMs: 0,
			});
			heldDuring = await checkoutMayBeHeld(root);
			return release;
		};
		const deps = worktreeOrchestratorDeps(
			plan,
			context,
			new FileAiddStore(root),
			async () => false,
			retake,
		);
		const result = await deps.finalizeWorktree?.(orchestratorExitCodes.success);
		expect(result?.mergeStatus).not.toBe('withheld');
		expect(heldDuring).toBe(true);
		expect(await checkoutMayBeHeld(root)).toBe(false);
	});

	test('a thrown-failure rollback keeps the worktree rather than write without the lease', async () => {
		const { plan, retake, root, worktree } = await worktreeRun('rollback');
		await mkdir(join(worktree.dir, '.aidd', 'iterations'), { recursive: true });
		await writeFile(join(worktree.dir, '.aidd', 'iterations', '001.log'), 'evidence');
		const writer = await liveWriter(root);
		await rollbackWorktreeRun(plan, retake);
		expect(existsSync(worktree.dir)).toBe(true);
		expect(existsSync(join(root, '.aidd', 'iterations', '001.log'))).toBe(false);
		await writer.release();
		await rollbackWorktreeRun(plan, retake);
		expect(existsSync(worktree.dir)).toBe(false);
	});
});
