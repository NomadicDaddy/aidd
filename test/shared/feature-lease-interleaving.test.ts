import { afterAll, describe, expect, mock, test } from 'bun:test';
import * as realFs from 'node:fs/promises';
import { join } from 'node:path';

import { testTempDir } from '../_helpers/temp.ts';

// The audit's interleaving (worktree-feature-leases clauses 12-20), made
// deterministic. D holds a lease and is dead. B starts to clear D's lease. At the first rename or
// remove B makes, A acquires just before it and C attempts just after it. The invariant: at most
// one run holds the feature, and the one that does still has its lease on disk.

const hook: { before?: () => Promise<void>; after?: () => Promise<void>; armed: boolean } = {
	armed: false,
};

async function fire<T>(op: () => Promise<T>): Promise<T> {
	if (!hook.armed) return op();
	hook.armed = false;
	await hook.before?.();
	const result = await op();
	await hook.after?.();
	return result;
}

// A listing that fails once, right after a claim is written (Morticia #40150).
const fault = { armed: false, failNextReaddir: false };

// The prune races (remediation-20261215-lease-release-prunes-empty-folders): a step run just
// before a release's rmdir, a step run just after an acquirer's mkdir, and claim writes that fail
// as Windows fails them on a folder pending delete.
const prune: {
	afterMkdir?: ((path: string) => Promise<void>) | undefined;
	beforeRmdir?: (() => Promise<void>) | undefined;
	writeFaults: { code: string; left: number };
} = { writeFaults: { code: 'EPERM', left: 0 } };

// Captured before mocking: afterwards the realFs namespace points at the mock as well.
const originalRename = realFs.rename;
const originalRm = realFs.rm;
const originalReaddir = realFs.readdir;
const originalRmdir = realFs.rmdir;
const originalMkdir = realFs.mkdir;
const originalWriteFile = realFs.writeFile;
mock.module('node:fs/promises', () => ({
	...realFs,
	mkdir: async (...args: Parameters<typeof realFs.mkdir>) => {
		const result = await originalMkdir(...args);
		const after = prune.afterMkdir;
		prune.afterMkdir = undefined;
		await after?.(String(args[0]));
		return result;
	},
	rmdir: async (...args: Parameters<typeof realFs.rmdir>) => {
		const before = prune.beforeRmdir;
		prune.beforeRmdir = undefined;
		await before?.();
		return originalRmdir(...args);
	},
	writeFile: (...args: Parameters<typeof realFs.writeFile>) => {
		const fault = prune.writeFaults;
		if (fault.left > 0 && String(args[0]).endsWith('.tmp')) {
			fault.left--;
			const err = Object.assign(new Error(`${fault.code}: pending delete`), {
				code: fault.code,
				syscall: 'open',
			});
			return Promise.reject(err);
		}
		return originalWriteFile(...args);
	},
	readdir: (...args: Parameters<typeof realFs.readdir>) => {
		if (fault.failNextReaddir) {
			fault.failNextReaddir = false;
			return Promise.reject(
				Object.assign(new Error('EPERM: listing refused'), { code: 'EPERM' }),
			);
		}
		return originalReaddir(...args);
	},
	rename: async (from: string, to: string) => {
		const result = await fire(() => originalRename(from, to));
		if (fault.armed) {
			fault.armed = false;
			fault.failNextReaddir = true;
		}
		return result;
	},
	rm: (path: string, options?: Parameters<typeof realFs.rm>[1]) =>
		fire(() => originalRm(path, options)),
}));

const { createFeatureLeaseService, readFeatureLeaseClaims } =
	await import('../../shared/src/metadata/feature-leases.ts');

const children: { kill: () => void }[] = [];
afterAll(() => {
	for (const child of children) child.kill();
});

async function initRepo(): Promise<string> {
	const dir = await testTempDir('lease-interleave-');
	const init = Bun.spawnSync(['git', 'init', '-q', dir], { windowsHide: true });
	if (init.exitCode !== 0) throw new Error('git init failed');
	return dir;
}

/** A pid that is certainly not running: a child that has already exited. */
function deadPid(): number {
	const child = Bun.spawnSync([process.execPath, '-e', 'console.log(process.pid)'], {
		stdout: 'pipe',
		windowsHide: true,
	});
	return Number(new TextDecoder().decode(child.stdout).trim());
}

/** A pid that stays alive for the test: a sleeping child. */
function livePid(): number {
	const child = Bun.spawn([process.execPath, '-e', 'await Bun.sleep(120000)'], {
		windowsHide: true,
	});
	children.push(child);
	return child.pid;
}

describe('feature lease interleaving (audit test 1)', () => {
	test('a stale-lease clear racing two acquirers leaves at most one holder, with its lease intact', async () => {
		const projectDir = await initRepo();
		const feature = 'race-feature';
		const service = (runId: string, pid: number) =>
			createFeatureLeaseService({ pid, projectDir, runId });

		// D: a dead holder's lease.
		expect((await service('run-D', deadPid()).acquire(feature)).acquired).toBe(true);

		const a = service('run-A', process.pid);
		const b = service('run-B', livePid());
		const c = service('run-C', livePid());
		const outcomes: Record<string, boolean> = {};
		hook.before = async () => {
			outcomes['A'] = (await a.acquire(feature)).acquired;
		};
		hook.after = async () => {
			outcomes['C'] = (await c.acquire(feature)).acquired;
		};
		hook.armed = true;
		outcomes['B'] = (await b.acquire(feature)).acquired;
		hook.armed = false;

		const holders = Object.entries(outcomes)
			.filter(([, acquired]) => acquired)
			.map(([run]) => run);
		// Exactly one holder: two would be the audit's fault, and none would make the test vacuous.
		expect(holders).toHaveLength(1);
		// Whoever holds it still has a lease naming it on disk.
		const common = join(projectDir, '.git', 'aidd-feature-leases');
		const onDisk = JSON.stringify(await listRecursive(common));
		for (const run of holders) expect(onDisk).toContain(`run-${run}`);
	});

	test('a listing that fails after the write leaves no own claim, and a retry is still refused (Morticia #40150)', async () => {
		const projectDir = await initRepo();
		const feature = 'listing-fault';
		expect(
			(
				await createFeatureLeaseService({
					pid: livePid(),
					projectDir,
					runId: 'run-B',
				}).acquire(feature)
			).acquired,
		).toBe(true);

		const a = createFeatureLeaseService({ pid: process.pid, projectDir, runId: 'run-A' });
		fault.armed = true;
		const first = await a.acquire(feature);
		expect(first.acquired).toBe(false);
		if (!first.acquired) expect(first.reason).toContain('lease directory unreadable');

		// A's claim went with the failed attempt, so only B's is on disk.
		const common = join(projectDir, '.git', 'aidd-feature-leases');
		const onDisk = JSON.stringify(await listRecursive(common));
		expect(onDisk).toContain('run-B');
		expect(onDisk).not.toContain('run-A');

		// Retrying with the listing working again, A is refused and told B holds it, never handed
		// the feature by an own claim left on disk.
		const retry = await a.acquire(feature);
		expect(retry.acquired).toBe(false);
		if (!retry.acquired) expect(retry.holder?.runId).toBe('run-B');
	});

	test('a lease directory that cannot be listed is reported, never read as "none held" (Roger #40162)', async () => {
		const projectDir = await initRepo();
		expect(
			(
				await createFeatureLeaseService({
					pid: livePid(),
					projectDir,
					runId: 'run-B',
				}).acquire('listed')
			).acquired,
		).toBe(true);
		fault.failNextReaddir = true;
		const { claims, unreadable } = await readFeatureLeaseClaims(projectDir);
		expect(claims).toEqual([]);
		expect(unreadable).toHaveLength(1);
		expect(unreadable[0]).toContain('aidd-feature-leases');
	});
});

describe('feature lease folder pruning races (remediation-20261215-lease-release-prunes-empty-folders)', () => {
	const service = (projectDir: string, runId: string, pid: number) =>
		createFeatureLeaseService({ pid, projectDir, runId });

	test('a claim arriving between the last claim going and the prune keeps the folder and the claim', async () => {
		const projectDir = await initRepo();
		const a = service(projectDir, 'run-A', process.pid);
		const b = service(projectDir, 'run-B', livePid());
		expect((await a.acquire('arrives')).acquired).toBe(true);
		let arrived = false;
		prune.beforeRmdir = async () => {
			arrived = (await b.acquire('arrives')).acquired;
		};
		await a.releaseAll();
		expect(arrived).toBe(true);
		const common = join(projectDir, '.git', 'aidd-feature-leases');
		expect(JSON.stringify(await listRecursive(common))).toContain('run-B');
		const late = await service(projectDir, 'run-C', livePid()).acquire('arrives');
		expect(late.acquired).toBe(false);
		if (!late.acquired) expect(late.holder?.runId).toBe('run-B');
	});

	test("a prune between an acquirer's mkdir and its write costs it one round, and it still acquires", async () => {
		const projectDir = await initRepo();
		let pruned = false;
		prune.afterMkdir = async (path) => {
			await originalRmdir(path);
			pruned = true;
		};
		const attempt = await service(projectDir, 'run-A', process.pid).acquire('pruned');
		expect(pruned).toBe(true);
		expect(attempt).toEqual({ acquired: true });
		const common = join(projectDir, '.git', 'aidd-feature-leases');
		expect(JSON.stringify(await listRecursive(common))).toContain('run-A');
	});

	test('a write refused as a folder pending delete is retried, but a refusal every round throws', async () => {
		const projectDir = await initRepo();
		prune.writeFaults = { code: 'EPERM', left: 1 };
		expect(await service(projectDir, 'run-A', process.pid).acquire('pending')).toEqual({
			acquired: true,
		});
		prune.writeFaults = { code: 'EACCES', left: 3 };
		await expect(
			service(projectDir, 'run-B', process.pid).acquire('refused'),
		).rejects.toMatchObject({ code: 'EACCES' });
		expect(prune.writeFaults.left).toBe(0);
	});
});

async function listRecursive(dir: string): Promise<string[]> {
	const out: string[] = [];
	for (const entry of await realFs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...(await listRecursive(path)));
		else out.push(await realFs.readFile(path, 'utf8').catch(() => ''));
	}
	return out;
}
