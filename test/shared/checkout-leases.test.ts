import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { CheckoutHeldError, holdCheckout } from '../../cli/src/checkout-lease.ts';
import {
	acquireCheckoutLease,
	checkoutMayBeHeld,
	modeMayMutateCheckout,
	resolveCheckoutLeaseDir,
} from '../../shared/src/metadata/checkout-leases.ts';
import { testTempDir } from '../_helpers/temp.ts';

// A standalone CLI run took no checkout ownership: only a per-feature lease, so two runs on
// different features wrote to one checkout together, and panel admission could not see a CLI run
// at all (audit-orchestrator-concurrency-1793600780). Every mutating run now holds a lease on the
// checkout it writes in.

async function runGit(cwd: string, args: string[]): Promise<void> {
	const proc = Bun.spawn(['git', '-C', cwd, ...args], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if ((await proc.exited) !== 0) {
		throw new Error(`git ${args.join(' ')} failed: ${await new Response(proc.stderr).text()}`);
	}
}

async function makeGitProject(prefix: string): Promise<string> {
	const dir = await testTempDir(prefix);
	await runGit(dir, ['init']);
	await writeFile(
		join(dir, '.git', 'config'),
		'[user]\n\temail = aidd-test@example.invalid\n\tname = aidd Test\n',
		{ flag: 'a' },
	);
	return dir;
}

async function deadPid(): Promise<number> {
	const proc = Bun.spawn([process.execPath, '-e', ''], { windowsHide: true });
	await proc.exited;
	return proc.pid;
}

const writer = (projectDir: string, runId: string, feature = 'coding') => ({
	directiveReadonly: false,
	isolated: false,
	mode: feature,
	projectDir,
	runId,
});

describe('checkout leases', () => {
	test('a second CLI writer in one checkout is refused, whatever its feature', async () => {
		const projectDir = await makeGitProject('aidd-checkout-cli-');
		const release = await holdCheckout(writer(projectDir, 'run-a'));
		expect(release).toBeDefined();
		expect(await checkoutMayBeHeld(projectDir)).toBe(true);
		// A coding run on another feature, and an audit, both write to the same checkout.
		for (const mode of ['coding', 'audit']) {
			const refused = holdCheckout(writer(projectDir, `run-${mode}`, mode));
			await expect(refused).rejects.toThrow(CheckoutHeldError);
			await expect(refused).rejects.toThrow('run run-a');
		}
		await release?.();
		expect(await checkoutMayBeHeld(projectDir)).toBe(false);
		const next = await holdCheckout(writer(projectDir, 'run-b'));
		expect(next).toBeDefined();
		await next?.();
	});

	test('a dead holder is recovered by the next contender', async () => {
		const projectDir = await makeGitProject('aidd-checkout-dead-');
		const pid = await deadPid();
		const crashed = await acquireCheckoutLease({
			executionDir: projectDir,
			pid,
			runId: 'gone',
		});
		expect(crashed.acquired).toBe(true);
		expect(await checkoutMayBeHeld(projectDir)).toBe(false);
		const release = await holdCheckout(writer(projectDir, 'run-after'));
		expect(release).toBeDefined();
		await release?.();
	});

	test('separate linked worktrees are independently eligible', async () => {
		const projectDir = await makeGitProject('aidd-checkout-wt-');
		await writeFile(join(projectDir, 'a.txt'), 'a\n');
		await runGit(projectDir, ['add', 'a.txt']);
		await runGit(projectDir, ['commit', '-m', 'init']);
		const worktreeDir = join(await testTempDir('aidd-checkout-wt-linked-'), 'wt');
		await runGit(projectDir, ['worktree', 'add', '-b', 'side', worktreeDir]);
		expect(await resolveCheckoutLeaseDir(worktreeDir)).not.toBe(
			await resolveCheckoutLeaseDir(projectDir),
		);
		const main = await holdCheckout(writer(projectDir, 'run-main'));
		const linked = await holdCheckout(writer(worktreeDir, 'run-linked'));
		expect(main).toBeDefined();
		expect(linked).toBeDefined();
		await main?.();
		await linked?.();
	});

	test('a project without git is guarded through its metadata folder', async () => {
		const projectDir = await testTempDir('aidd-checkout-plain-');
		expect(await resolveCheckoutLeaseDir(projectDir)).toBe(
			join(projectDir, '.aidd', 'checkout-lease'),
		);
		const release = await holdCheckout(writer(projectDir, 'run-a'));
		await expect(holdCheckout(writer(projectDir, 'run-b'))).rejects.toThrow(CheckoutHeldError);
		await release?.();
	});

	// Running unleased where locality can't be proven would let two writers share the checkout, so
	// the lease is refused there, as a feature lease is (Morticia #46073).
	test('a writer is refused where the lease cannot be held, and leaves no claim', async () => {
		const projectDir = await makeGitProject('aidd-checkout-darwin-');
		const lease = await acquireCheckoutLease({
			executionDir: projectDir,
			pid: process.pid,
			platform: 'darwin',
			runId: 'run-mac',
		});
		expect(lease).toEqual({
			acquired: false,
			holder: null,
			reason: "volume locality can't be verified on macOS",
		});
		const refused = holdCheckout({ ...writer(projectDir, 'run-mac'), platform: 'darwin' });
		await expect(refused).rejects.toThrow(CheckoutHeldError);
		await expect(refused).rejects.toThrow('--worktree');
		expect(await checkoutMayBeHeld(projectDir)).toBe(false);
		// A run isolated in its own worktree, or a read-only one, is not affected.
		const isolated = {
			...writer(projectDir, 'iso'),
			isolated: true,
			platform: 'darwin' as const,
		};
		expect(await holdCheckout(isolated)).toBeUndefined();
	});

	test('an isolated or read-only run takes no lease and writes nothing', async () => {
		const projectDir = await testTempDir('aidd-checkout-none-');
		const isolated = { ...writer(projectDir, 'iso'), isolated: true };
		const readonly = { ...writer(projectDir, 'ro', 'directive'), directiveReadonly: true };
		for (const input of [isolated, readonly, writer(projectDir, 'dir', 'director')]) {
			expect(await holdCheckout(input)).toBeUndefined();
		}
		expect(existsSync(join(projectDir, '.aidd', 'checkout-lease'))).toBe(false);
	});

	test('the mode classification admission and the CLI share', () => {
		for (const mode of ['audit', 'coding', 'interview', 'todo', 'triumvirate', 'validate']) {
			expect(modeMayMutateCheckout(mode, false)).toBe(true);
		}
		expect(modeMayMutateCheckout('director', false)).toBe(false);
		expect(modeMayMutateCheckout('directive', false)).toBe(true);
		expect(modeMayMutateCheckout('directive', true)).toBe(false);
	});
});
