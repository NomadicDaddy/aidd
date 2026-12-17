import { readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { repoRootKey } from './test-run-lock.ts';
import { acquireRunLock } from './test-run/run-lock.ts';

const TEST_TEMP_PREFIX = 'aidd-tests-';

// Idle time before an unlocked tree is treated as abandoned. The lock and the endpoint
// listing already exclude a live run; the age gate is a second margin against a tree a
// run's leftover worker is still writing (the boundary in test-run-lock.ts).
const ORPHAN_MAX_AGE_MS = 60 * 60 * 1000;

// Single parent directory for every temp fixture a test suite creates, scoped per
// repository root with the SAME key as the test-run lock: a sweep may only delete a tree
// whose owning lock it can observe, so concurrent suites in other checkouts (aidd
// worktrees, parallel clones) never lose live fixtures. Keeping fixtures under one root
// turns cleanup into a single tree removal — the [test].preload sweeps it at suite start
// and the gate's coverage run (run-test-coverage.ts) backstops it between runs.
export function testTempRootFor(rootDir: string): string {
	return join(tmpdir(), `${TEST_TEMP_PREFIX}${repoRootKey(rootDir)}`);
}

// Removes trees left by roots that will never run again (a deleted aidd worktree's key
// never recurs, so its own start-of-run sweep can't reclaim it). The sweep takes that key's
// run lock first, which also lists no live endpoint of any run of that key, and deletes only
// while holding it, so no run of that key can start or be alive during the delete. A tree
// still young after that is left (criterion 6 of
// remediation-20261217-test-run-lock-rewrite-race-clears-live-fixtures).
export async function sweepOrphanTestTempTrees(
	ownRootDir: string,
	acquire: typeof acquireRunLock = acquireRunLock,
): Promise<void> {
	const ownRoot = testTempRootFor(ownRootDir);
	let entries: string[];
	try {
		entries = readdirSync(tmpdir());
	} catch {
		return;
	}
	for (const name of entries) {
		const path = join(tmpdir(), name);
		if (!name.startsWith(TEST_TEMP_PREFIX) || path === ownRoot) continue;
		const acquisition = await acquire(name.slice(TEST_TEMP_PREFIX.length));
		if (acquisition.kind !== 'held') continue;
		try {
			if (idleFor(path) >= ORPHAN_MAX_AGE_MS) await removeTempTree(path);
		} finally {
			await acquisition.run.release();
		}
	}
}

/** Milliseconds since `path` last changed, or 0 when it cannot be read (so it is left). */
function idleFor(path: string): number {
	try {
		return Date.now() - statSync(path).mtimeMs;
	} catch {
		return 0;
	}
}

/**
 * Removes a test temp tree at the end of its use, or leaves it and says so when it is still busy
 * after removeTempTree's retries (EBUSY, ENOTEMPTY or EPERM). A left tree is reclaimed later: the
 * next `bun run test` in the same checkout removes its own temp root before its tests start, and
 * a root whose checkout never runs again goes to sweepOrphanTestTempTrees once idle and unlocked.
 * Any other error is thrown as it was. Production cleanup uses removeTempTree itself.
 * (remediation-20261127-no-project-launch-cleanup-ebusy-under-full-suite-load; Steward #69697,
 * Roger #69695, #69740.)
 * @param dir The tree.
 * @param context Who is leaving it and why that is safe, for the log line.
 * @returns True when the tree was removed, false when it was left.
 */
export async function removeTempTreeOrLeave(dir: string, context: string): Promise<boolean> {
	try {
		await removeTempTree(dir);
		return true;
	} catch (err) {
		const code =
			typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : '';
		if (code !== 'EBUSY' && code !== 'ENOTEMPTY' && code !== 'EPERM') throw err;
		console.warn(`${context}: left ${dir}, still ${code} after removeTempTree's retries.`);
		return false;
	}
}
