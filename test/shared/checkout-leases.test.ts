import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beginRunCheckout, CheckoutHeldError, holdCheckout } from '../../cli/src/checkout-lease.ts';
import {
	acquireCheckoutLease,
	checkoutMayBeHeld,
	modeMayMutateCheckout,
	resolveCheckoutLeaseDir,
} from '../../shared/src/metadata/checkout-leases.ts';
import { leavesProjectAlone, worksInOwnWorktree } from '../../shared/src/runs/isolation.ts';
import { testTempDir } from '../_helpers/temp.ts';

// A standalone CLI run took no checkout ownership: only a per-feature lease, so two runs on
// different features wrote to one checkout together, and panel admission could not see a CLI run
// at all (worktree-feature-leases clause 21; run-admission-queue clause 16). Every mutating run
// now holds a lease on the checkout it writes in.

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
	mode: feature,
	projectDir,
	runId,
	waitMs: 0,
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
		await expect(refused).rejects.toThrow("this run won't start");
		expect(await checkoutMayBeHeld(projectDir)).toBe(false);
		// A read-only run is not affected.
		const readonly = { ...writer(projectDir, 'ro', 'director'), platform: 'darwin' as const };
		expect(await holdCheckout(readonly)).toBeUndefined();
	});

	// A worktree run holds the checkout only while setup scaffolds into it, so a contender waits
	// for that rather than failing (Roger #46078).
	test('a contender waits for a short holder, then takes the checkout', async () => {
		const projectDir = await makeGitProject('aidd-checkout-wait-');
		const release = await holdCheckout(writer(projectDir, 'run-setup'));
		setTimeout(() => void release?.(), 300);
		const next = await holdCheckout({ ...writer(projectDir, 'run-next'), waitMs: 10_000 });
		expect(next).toBeDefined();
		await next?.();
	});

	// A claim being deleted can read as unreadable on Windows: that names no holder, and is waited
	// on, not taken as a final refusal (Morticia #46109).
	test('an unreadable claim is waited on, then the checkout is taken once it is gone', async () => {
		const projectDir = await makeGitProject('aidd-checkout-unreadable-');
		const dir = await resolveCheckoutLeaseDir(projectDir);
		await mkdir(dir, { recursive: true });
		const claim = join(dir, 'unknown.1.claim.json');
		await writeFile(claim, 'not json');
		await expect(holdCheckout(writer(projectDir, 'run-now'))).rejects.toThrow(
			'a run aidd could not identify is writing',
		);
		setTimeout(() => void rm(claim, { force: true }), 300);
		const next = await holdCheckout({ ...writer(projectDir, 'run-later'), waitMs: 10_000 });
		expect(next).toBeDefined();
		await next?.();
	});

	test('the run id the lease carries is the launcher id, or a new run id', async () => {
		const projectDir = await makeGitProject('aidd-checkout-id-');
		const plan = { mode: 'coding', projectDir };
		const launched = await beginRunCheckout(plan, false, 'run_launcher_1');
		expect(launched.runId).toBe('run_launcher_1');
		await launched.release();
		const bare = await beginRunCheckout(plan, false, undefined);
		expect(bare.runId).toMatch(/^cli_/);
		await bare.release();
	});

	// After the merge-back a worktree run still appends its summary and cleans the project's
	// iteration logs, so the re-taken lease lasts until the run itself ends (Roger #46102).
	test('a worktree run gives the checkout back after setup and keeps a retake until it ends', async () => {
		const projectDir = await makeGitProject('aidd-checkout-retake-');
		const run = await beginRunCheckout({ mode: 'coding', projectDir }, false, 'run_wt');
		await run.afterWorktreeSetup({ mode: 'coding', worktree: {} });
		expect(await checkoutMayBeHeld(projectDir)).toBe(false);
		expect(await run.retake()).toBeUndefined();
		expect(await checkoutMayBeHeld(projectDir)).toBe(true);
		await run.retake();
		expect(await checkoutMayBeHeld(projectDir)).toBe(true);
		await run.release();
		expect(await checkoutMayBeHeld(projectDir)).toBe(false);
		// A live-tree run keeps it through setup.
		const live = await beginRunCheckout({ mode: 'coding', projectDir }, false, 'run_live');
		await live.afterWorktreeSetup({ mode: 'coding' });
		expect(await checkoutMayBeHeld(projectDir)).toBe(true);
		await live.release();
	});

	test('a run works in its own worktree when it codes there, or holds in a mode that can', () => {
		const own = (mode: string, hold: boolean, worktree = true) =>
			worksInOwnWorktree({ hold, mode, worktree });
		expect(own('coding', false)).toBe(true);
		for (const mode of ['coding', 'directive', 'validate']) {
			expect(own(mode, true)).toBe(true);
			expect(own(mode, true, false)).toBe(false);
		}
		expect(own('validate', false)).toBe(false);
		expect(own('audit', true)).toBe(false);
	});

	test('a held read-only directive takes the checkout, and gives it back while it works', async () => {
		const held = { directiveReadonly: true, worktreeHold: true };
		expect(leavesProjectAlone({ directiveReadonly: true })).toBe(true);
		expect(leavesProjectAlone(held)).toBe(false);
		const projectDir = await makeGitProject('aidd-checkout-held-');
		const plan = { mode: 'directive', projectDir };
		const run = await beginRunCheckout(plan, leavesProjectAlone(held), 'run_held');
		expect(await checkoutMayBeHeld(projectDir)).toBe(true);
		await run.afterWorktreeSetup({ mode: 'directive', worktree: { hold: true } });
		expect(await checkoutMayBeHeld(projectDir)).toBe(false);
		await run.retake();
		expect(await checkoutMayBeHeld(projectDir)).toBe(true);
		await run.release();
	});

	// Setup writes .aidd metadata, scaffolded assets, a git init and the stop file into the project's
	// checkout, so the lease must already be held when those run (Roger #46078).
	test('the CLI takes the checkout before any setup write', async () => {
		const app = await Bun.file(join(import.meta.dir, '../../cli/src/app.ts')).text();
		const lease = app.indexOf('await beginRunCheckout(');
		expect(lease).toBeGreaterThan(0);
		for (const write of [
			'await ensureMetadata(',
			'await scaffoldProjectAssets(',
			'await initGitAndProtectStaged(',
			'await clearUnclaimedProjectStopFile(',
			'await prepareWorktreeRun(',
		]) {
			expect(app.indexOf(write)).toBeGreaterThan(lease);
		}
	});

	test('a read-only run takes no lease and writes nothing', async () => {
		const projectDir = await testTempDir('aidd-checkout-none-');
		const readonly = { ...writer(projectDir, 'ro', 'directive'), directiveReadonly: true };
		for (const input of [readonly, writer(projectDir, 'dir', 'director')]) {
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
