import { afterEach, describe, expect, test } from 'bun:test';

import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { RunProcessLiveness } from '../../shared/src/metadata/active-runs/liveness.ts';
import { acquireStartLock, type StartLockDeps } from '../../scripts/lib/start-web/start-lock.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

const roots: string[] = [];

afterEach(async () => {
	for (const root of roots.splice(0)) await removeTempTree(root);
});

function lockPath(): string {
	const root = testTempDirSync('aidd-start-lock-');
	roots.push(root);
	return join(root, 'start-web.lock');
}

/** A start with its own pid; every other holder's liveness is what the test says it is. */
function deps(pid: number, others: RunProcessLiveness): StartLockDeps {
	return {
		liveness: async () => others,
		ownStartId: async () => `start-${pid}`,
		pid,
	};
}

function holderPid(path: string): number {
	return (JSON.parse(readFileSync(path, 'utf8')) as { pid: number }).pid;
}

const canLink = (() => {
	const path = lockPath();
	try {
		symlinkSync(join(path, '..', 'nowhere'), path);
		return true;
	} catch {
		return false;
	}
})();

describe('acquireStartLock', () => {
	test('a free lock is taken, and released only by its holder', async () => {
		const path = lockPath();
		const lock = await acquireStartLock(path, deps(101, 'alive'));
		expect(lock.kind).toBe('taken');
		expect(holderPid(path)).toBe(101);
		if (lock.kind === 'taken') lock.release();
		expect(existsSync(path)).toBe(false);
	});

	test('a live holder refuses a second start, naming its pid', async () => {
		const path = lockPath();
		await acquireStartLock(path, deps(101, 'alive'));
		const second = await acquireStartLock(path, deps(202, 'alive'));
		expect(second).toMatchObject({ kind: 'held' });
		if (second.kind === 'held') expect(second.reason).toContain('pid 101');
		expect(holderPid(path)).toBe(101);
	});

	test('a holder whose identity cannot be checked still refuses', async () => {
		const path = lockPath();
		await acquireStartLock(path, deps(101, 'alive'));
		expect((await acquireStartLock(path, deps(202, 'unknown'))).kind).toBe('held');
	});

	test('a dead holder, gone or with its pid reused, is taken over', async () => {
		const path = lockPath();
		await acquireStartLock(path, deps(101, 'alive'));
		const lock = await acquireStartLock(path, deps(202, 'dead'));
		expect(lock.kind).toBe('taken');
		expect(holderPid(path)).toBe(202);
		expect(existsSync(`${path}.takeover-101`)).toBe(false);
	});

	test('of two starts that find the same dead holder, one takes it over', async () => {
		const path = lockPath();
		await acquireStartLock(path, deps(101, 'alive'));
		const results = await Promise.all([
			acquireStartLock(path, deps(202, 'dead')),
			acquireStartLock(path, deps(303, 'dead')),
		]);
		expect(results.filter((result) => result.kind === 'taken')).toHaveLength(1);
		expect([202, 303]).toContain(holderPid(path));
	});

	test('a takeover marker left by another start refuses and names the marker', async () => {
		const path = lockPath();
		await acquireStartLock(path, deps(101, 'alive'));
		writeFileSync(`${path}.takeover-101`, '{}', 'utf8');
		const lock = await acquireStartLock(path, deps(202, 'dead'));
		expect(lock).toMatchObject({ kind: 'held' });
		if (lock.kind === 'held') expect(lock.reason).toContain(`${path}.takeover-101`);
		expect(holderPid(path)).toBe(101);
	});

	test('release leaves a lock that another start has since taken over', async () => {
		const path = lockPath();
		const first = await acquireStartLock(path, deps(101, 'alive'));
		await acquireStartLock(path, deps(202, 'dead'));
		if (first.kind === 'taken') first.release();
		expect(holderPid(path)).toBe(202);
	});

	test('an unreadable lock refuses', async () => {
		const path = lockPath();
		writeFileSync(path, 'not json', 'utf8');
		const lock = await acquireStartLock(path, deps(202, 'dead'));
		expect(lock).toMatchObject({ kind: 'held' });
		expect(readFileSync(path, 'utf8')).toBe('not json');
	});

	test.skipIf(!canLink)('a link at the lock path, even a dangling one, refuses', async () => {
		const path = lockPath();
		symlinkSync(join(path, '..', 'elsewhere'), path);
		const lock = await acquireStartLock(path, deps(202, 'dead'));
		expect(lock).toMatchObject({ kind: 'held' });
		if (lock.kind === 'held') expect(lock.reason).toContain('is a link');
		expect(existsSync(join(path, '..', 'elsewhere'))).toBe(false);
	});
});
