// Loaded by bunfig.toml's [test].preload before every `bun test` for this repository.
// Two suites running at once corrupt shared state (the fixture trees under testTempRoot,
// ports) and fail dozens of unrelated tests, so the second run refuses to
// start instead. Crashed runs leave a stale lock that clears itself on the next attempt.
//
// scripts/run-tests.ts (the `bun run test` wrapper) owns the lock/sweep/cleanup for
// parallel runs: every `bun test --parallel` worker loads this preload too, and
// worker-scoped locking would make siblings refuse each other while a worker-scoped sweep
// would delete live sibling fixtures. The wrapper records the `bun test` pid it spawned on
// the lock; a worker whose parent IS that pid belongs to the owned run and skips lock,
// sweep, and cleanup entirely.
import { afterAll } from 'bun:test';
import { disableAiCallLog } from 'aidd-shared/lib/aiCallLog';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';

import { isolatedProfilePath, isolationProblem } from '../scripts/lib/test-run/isolated-profile.ts';
import { acquireTestRunLock, readActiveTestRun } from '../scripts/lib/test-run-lock.ts';
import { sweepOrphanTestTempTrees } from '../scripts/lib/test-temp-root.ts';
import { getUserConfigPath } from '../shared/src/config/read.ts';
import { removeTempTree } from '../shared/src/lib/remove-temp-tree.ts';
import { testTempRoot } from './_helpers/temp.ts';

// The AI-call log resolves to `logs/ai-calls.jsonl` relative to cwd when no startup has set a
// directory, which for `bun test` is this repository's own operational log. Any suite that drives
// an agent client against a stubbed fetch therefore appended fabricated calls to it: 14,609 of the
// 51,931 entries in the rotated log were `provider":"test"`, and nearly every `director_chat` row
// in it was a test. Disabled here rather than per-suite so a suite added later cannot reintroduce
// it — this runs in every worker, including those the parallel wrapper owns, because it sits
// outside the lock block below.
disableAiCallLog();

async function wrapperOwnsThisRun(): Promise<boolean> {
	for (let attempt = 0; attempt < 2; attempt++) {
		const record = readActiveTestRun(process.cwd());
		if (record === undefined) return false;
		if (record.pid === process.pid) return false;
		if (record.testParentPid !== undefined) {
			// process.ppid: this process is one of the owned run's workers. process.pid: this
			// process IS the spawned `bun test` (in case the parent also loads the preload).
			return record.testParentPid === process.ppid || record.testParentPid === process.pid;
		}
		// A live record without a marked child pid is either a foreign run (refuse below) or a
		// wrapper that spawned us microseconds ago and has not written the child pid yet. One
		// short re-read settles it; the delay only affects runs that would refuse anyway.
		if (attempt === 0) await Bun.sleep(250);
	}
	return false;
}

const ownedByWrapper = await wrapperOwnsThisRun();

// No test may read the operator's profile or keys (test-suite-never-reads-the-user-config). Under
// `bun run test` (ownership from the lock, not the marker) the profile must be this checkout's
// isolated one; a direct `bun test` that could reach the operator's profile or keys is refused.
// Either fails the run before any test body starts.
const home = homedir();
const isolation = isolationProblem({
	env: process.env,
	expectedProfile: isolatedProfilePath(process.cwd()),
	home,
	ownedByWrapper,
	userConfigExists: existsSync(getUserConfigPath()),
});
if (isolation !== undefined) {
	console.error(`The test profile is not isolated: ${isolation}.`);
	process.exit(1);
}

if (!ownedByWrapper) {
	const lock = acquireTestRunLock(process.cwd());
	if (lock === undefined) {
		const active = readActiveTestRun(process.cwd());
		console.error(
			`Another bun test for this repository is already running (pid ${active?.pid ?? 'unknown'}). ` +
				'Concurrent runs corrupt shared fixtures and produce phantom failures - wait for it to ' +
				'finish (or kill it), then re-run. (For parallel runs, use `bun run test` - it owns ' +
				'the lock for all of its workers.)',
		);
		process.exit(1);
	}

	// The lock guarantees no other suite for this repo is running, so everything under
	// testTempRoot is litter from a previous (possibly killed) run - sweep it before tests.
	// Trees abandoned by deleted checkouts (whose key never runs again) go with it.
	await removeTempTree(testTempRoot);
	await sweepOrphanTestTempTrees(process.cwd());

	// bun test does not fire process.on('exit') handlers, so end-of-run cleanup lives in a
	// global afterAll (preload hooks span the whole run). A killed run skips it; the stale
	// lock self-clears on the next acquire and the sweep above catches the leftover tree.
	afterAll(async () => {
		lock.release();
		// Best-effort: a child that outlives the suite can hold a handle on Windows. The retry
		// usually outlasts it; a handle that survives even that leaves the tree for the sweep at
		// the next suite start.
		await removeTempTree(testTempRoot).catch(() => {});
	});
}
