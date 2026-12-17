/**
 * The test-run lock: one test run per checkout at a time. Concurrent `bun test` runs of the same
 * root corrupt shared state (the fixture trees under testTempRoot, ports); runs rooted elsewhere
 * are unrelated.
 *
 * The lock is a set of OS-held endpoints (scripts/lib/test-run/run-lock.ts), so a crashed run's
 * lock frees itself with its process and nothing is ever deleted by path
 * (remediation-20261217-test-run-lock-rewrite-race-clears-live-fixtures). Liveness is read only
 * from the OS's list of endpoints (scripts/lib/test-run/endpoints.ts), and a listing that cannot
 * be read counts as held.
 *
 * Boundary accepted by aidd's owner (Alice #102526): workers that outlive both run-tests and their
 * `bun test` parent are not tracked; by then the run is over and has no live result to protect.
 */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

import { type Admission, type AdmissionRole, admitToRun, RUN_ENV } from './test-run/admission.ts';
import { currentEndpointPlatform, listEndpoints } from './test-run/endpoints.ts';
import { phaseMarksFor } from './test-run/phase-marks.ts';
import {
	acquireRunLock,
	type AcquireRunOptions,
	type HeldRun,
	type RunAcquisition,
	type RunEndpoint,
	runEndpointsOf,
} from './test-run/run-lock.ts';

/** How long a process with a run token re-lists before refusing. */
const ADMISSION_WAIT_MS = 5_000;

// Shared identity for everything that is scoped per repository root (the run lock, the
// test temp tree). Lock and temp-tree boundaries MUST agree: a sweep may only touch
// trees whose owning lock it can observe.
function repoRootKey(rootDir: string): string {
	return createHash('sha256').update(resolve(rootDir).toLowerCase()).digest('hex').slice(0, 16);
}

/** Starts a new run of `rootDir`'s checkout, or says why another run forbids it. */
function acquireTestRunLock(
	rootDir: string,
	options: AcquireRunOptions = {},
): Promise<RunAcquisition> {
	return acquireRunLock(repoRootKey(rootDir), options);
}

/**
 * The run lock for a gate step that must not run beside another suite of this checkout, or
 * undefined after saying why: a concurrent suite corrupts shared fixtures, and a gate that went
 * ahead, or skipped and passed, would report tests it did not validate.
 */
async function takeTestRunLockForGate(rootDir: string): Promise<HeldRun | undefined> {
	const acquisition = await acquireTestRunLock(rootDir);
	if (acquisition.kind === 'held') return acquisition.run;
	console.error(`[FAIL] ${acquisition.reason}; tests were NOT validated by this run`);
	return undefined;
}

/** The env entry that hands run `run` to a child the holder starts. */
function runEnvFor(run: Pick<HeldRun, 'key' | 'token'>): Record<string, string> {
	return { [RUN_ENV]: `${run.key}:${run.token}` };
}

/**
 * Whether this process belongs to the run that started it: 'fresh' when its env carries no token
 * for this checkout, 'admitted' once the OS shows its delegation, otherwise 'refused'.
 */
function admitTestProcess(
	rootDir: string,
	role: AdmissionRole,
	env: NodeJS.ProcessEnv = process.env,
): Promise<Admission> {
	const platform = currentEndpointPlatform();
	return admitToRun({
		env,
		key: repoRootKey(rootDir),
		list: () => listEndpoints(platform),
		marks: phaseMarksFor(rootDir),
		pid: process.pid,
		platform,
		ppid: process.ppid,
		role,
		waitMs: ADMISSION_WAIT_MS,
	});
}

/**
 * The live endpoints of checkout `key`'s runs, or undefined when the listing cannot be read (which
 * callers treat as held).
 */
async function liveRunEndpoints(key: string): Promise<RunEndpoint[] | undefined> {
	const listing = await listEndpoints();
	return listing.kind === 'listed' ? runEndpointsOf(listing.names, key) : undefined;
}

export {
	acquireTestRunLock,
	admitTestProcess,
	liveRunEndpoints,
	repoRootKey,
	runEnvFor,
	takeTestRunLockForGate,
};
export type { HeldRun };
