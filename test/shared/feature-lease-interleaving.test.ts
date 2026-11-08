import { afterAll, describe, expect, mock, test } from 'bun:test';
import * as realFs from 'node:fs/promises';
import { join } from 'node:path';

import { testTempDir } from '../_helpers/temp.ts';

// The audit's interleaving (record audit-orchestrator-concurrency-1793600780-...), made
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

// Captured before mocking: afterwards the realFs namespace points at the mock as well.
const originalRename = realFs.rename;
const originalRm = realFs.rm;
const originalReaddir = realFs.readdir;
mock.module('node:fs/promises', () => ({
	...realFs,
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

async function listRecursive(dir: string): Promise<string[]> {
	const out: string[] = [];
	for (const entry of await realFs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...(await listRecursive(path)));
		else out.push(await realFs.readFile(path, 'utf8').catch(() => ''));
	}
	return out;
}
