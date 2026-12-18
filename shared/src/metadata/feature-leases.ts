// Cross-worktree feature leases. Concurrent runs against one project, each possibly in its own
// linked worktree, coordinate feature selection through claim files under git's COMMON directory
// (`git rev-parse --git-common-dir`), which every linked worktree shares:
// <common>/aidd-feature-leases/<feature key>/<runId>.<pid>.<uuid>.json.
//
// A contender writes its own claim, then lists the feature's directory, and holds the lease only if
// no foreign claim there may still be alive. Otherwise it removes its claim and backs off. No step
// ever acts on whatever happens to be at a shared path, so the reclaim race the audit found
// (worktree-feature-leases clauses 12-20) has no window left. A foreign claim is deleted only
// when its holder is definitively gone (ESRCH, or a reused pid), by whoever looks: a contender, or
// the web's dead-run reap. The web can be wrong about a run without deleting a live claim.
//
// In-process release happens in the orchestrator's terminal writeRunSummary. A hard process death
// is cleared by the next contender or by the web reap, once the holder's pid is gone.

import type { Dirent } from 'node:fs';

import { readdir, rm, rmdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import { gitExecutable } from '../lib/executables.ts';
import { isProcessDefinitelyGone } from '../lib/processLiveness.ts';
import { readProcessEntry } from '../lib/processTable.ts';
import { volumeLocalityRefusal } from '../lib/volumeLocality.ts';
import { buildProjectCommandEnv } from '../subprocess-env.ts';
import { acquireClaim, type FeatureLeaseAttempt } from './claim-acquire.ts';
import {
	type ClaimFile,
	claimKey,
	deleteClaimIfHolderGone,
	type FeatureLeaseRecord,
	isFsError,
	listClaims,
} from './feature-lease-claims.ts';

export type { FeatureLeaseAttempt } from './claim-acquire.ts';
export type { FeatureLeaseRecord } from './feature-lease-claims.ts';

export interface FeatureLeaseService {
	/** Acquire, or re-enter, the lease on a feature. Reentrant for this runId and pid together.
	 * Trivially succeeds when the project is not a git repository: without git there are no linked
	 * worktrees and no concurrent-run surface to guard. Refuses, with the reason, when the lease
	 * directory's volume can't be proven local. */
	acquire: (featureId: string) => Promise<FeatureLeaseAttempt>;
	/** Release every claim this run and pid hold. Best-effort: never throws. */
	releaseAll: () => Promise<void>;
	/** Each distinct warning an acquire raised, for the run summary (design revision 6). */
	warnings: () => readonly string[];
}

const LEASE_DIR_NAME = 'aidd-feature-leases';

/** Resolve the shared lease directory for a project: `<git common dir>/aidd-feature-leases`.
 * Returns null when it cannot be resolved (not a git repository, or git missing from PATH:
 * Bun.spawn throws ENOENT rather than exiting non-zero for an absent binary). */
export async function resolveFeatureLeaseDir(projectDir: string): Promise<null | string> {
	try {
		const proc = Bun.spawn(
			[gitExecutable(), '-C', projectDir, 'rev-parse', '--git-common-dir'],
			{
				env: buildProjectCommandEnv(),
				stderr: 'pipe',
				stdout: 'pipe',
				windowsHide: true,
			},
		);
		const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
		const commonDir = stdout.trim();
		if (code !== 0 || commonDir === '') return null;
		// git prints a relative path (".git") when asked from the main checkout's root.
		return join(resolve(projectDir, commonDir), LEASE_DIR_NAME);
	} catch {
		return null;
	}
}

/**
 * This process's start identity, read once more if the first read fails.
 * @param pid - The process whose identity is read.
 * @returns Its start identity, or undefined when it couldn't be read.
 */
export async function readOwnStartId(pid: number): Promise<string | undefined> {
	for (let attempt = 0; attempt < 2; attempt++) {
		const startId = (await readProcessEntry(pid).catch(() => null))?.startId;
		if (startId !== undefined) return startId;
	}
	return undefined;
}

interface LeaseIdentity {
	pid: number;
	projectDir: string;
	runId: string;
}

/** One service's state: what it acquired, what it warned, and its once-read lookups. */
interface LeaseServiceState {
	/**
	 * Reentrancy is what this service acquired, never what happens to be on disk: an own claim
	 * left behind by a failed attempt must not read as held (Morticia #40150).
	 */
	held: Set<string>;
	input: LeaseIdentity;
	leaseDir: () => Promise<null | string>;
	/** Why the lease directory's volume can't be trusted, or undefined. */
	refusal: (dir: string) => Promise<string | undefined>;
	startId: () => Promise<string | undefined>;
	warnings: Set<string>;
}

export function createFeatureLeaseService(input: LeaseIdentity): FeatureLeaseService {
	let leaseDirPromise: Promise<null | string> | undefined;
	let refusalPromise: Promise<string | undefined> | undefined;
	let startIdPromise: Promise<string | undefined> | undefined;
	const state: LeaseServiceState = {
		held: new Set<string>(),
		input,
		leaseDir: () => (leaseDirPromise ??= resolveFeatureLeaseDir(input.projectDir)),
		// The common directory itself exists; the lease directory under it may not yet.
		refusal: (dir) => (refusalPromise ??= volumeLocalityRefusal(dirname(dir))),
		startId: () => (startIdPromise ??= readOwnStartId(input.pid)),
		warnings: new Set<string>(),
	};
	return {
		acquire: (featureId) => acquireLease(state, featureId),
		async releaseAll(): Promise<void> {
			state.held.clear();
			const dir = await state.leaseDir();
			if (dir === null) return;
			for (const { claim, featureDir } of (await allClaims(dir)).entries) {
				if (claim.record?.runId !== input.runId || claim.record.pid !== input.pid) continue;
				await rm(join(featureDir, claim.name), { force: true }).catch(() => {});
			}
			await pruneEmptyFeatureDirs(dir);
		},
		warnings: () => [...state.warnings],
	};
}

/**
 * Removes every empty feature directory under the lease directory: the ones this release emptied,
 * and any an earlier run left. A non-recursive rmdir removes only an empty directory and checks at
 * the moment it removes, so one holding a claim, a claim being written or any other file stays.
 * A contender that made a directory and hasn't written into it yet takes its round again
 * (acquireClaim). Best-effort: every error is ignored, and the lease directory itself stays.
 * @param leaseDir - The project's lease directory.
 */
async function pruneEmptyFeatureDirs(leaseDir: string): Promise<void> {
	const entries = await readdir(leaseDir, { withFileTypes: true }).catch(() => []);
	for (const entry of entries) {
		if (entry.isDirectory()) await rmdir(join(leaseDir, entry.name)).catch(() => {});
	}
}

/** The service's acquire (FeatureLeaseService.acquire). */
async function acquireLease(
	state: LeaseServiceState,
	featureId: string,
): Promise<FeatureLeaseAttempt> {
	const dir = await state.leaseDir();
	if (dir === null) return { acquired: true };
	const key = claimKey(featureId);
	if (state.held.has(key)) return { acquired: true };
	const refusal = await state.refusal(dir);
	if (refusal !== undefined) return { acquired: false, holder: null, reason: refusal };
	const startId = await state.startId();
	const owner: FeatureLeaseRecord = {
		acquiredAt: new Date().toISOString(),
		featureId,
		pid: state.input.pid,
		runId: state.input.runId,
		...(startId === undefined ? {} : { startId }),
	};
	const attempt = await acquireClaim(join(dir, key), owner);
	if (!attempt.acquired) return attempt;
	state.held.add(key);
	if (startId !== undefined) return attempt;
	const warning = `feature lease: this run's start identity (pid ${String(state.input.pid)}) couldn't be read, so its claim can't be told from a reused pid`;
	state.warnings.add(warning);
	return { acquired: true, warning };
}

/** Every claim under the lease directory, with the feature directory that holds it. */
interface ClaimInventory {
	entries: { claim: ClaimFile; featureDir: string }[];
	/** Directories that couldn't be listed, so their claims are unknown, not absent. */
	unreadable: string[];
}

/** Every claim under the lease directory, with the feature directory that holds it. Only
 * directories are feature directories: an old-layout `<key>.json` file is ignored, as designed. */
async function allClaims(leaseDir: string): Promise<ClaimInventory> {
	const inventory: ClaimInventory = { entries: [], unreadable: [] };
	let features: Dirent[];
	try {
		features = await readdir(leaseDir, { withFileTypes: true });
	} catch (err) {
		if (!isFsError(err, 'ENOENT')) inventory.unreadable.push(leaseDir);
		return inventory;
	}
	for (const feature of features) {
		if (!feature.isDirectory()) continue;
		const featureDir = join(leaseDir, feature.name);
		try {
			for (const claim of (await listClaims(featureDir)).claims) {
				inventory.entries.push({ claim, featureDir });
			}
		} catch {
			inventory.unreadable.push(featureDir);
		}
	}
	return inventory;
}

export interface FeatureLeaseClaimView {
	name: string;
	/** True unless the holder is definitively gone; the reaper keeps every such claim. */
	possiblyAlive: boolean;
	record: FeatureLeaseRecord | null;
}

/** Every claim in a project's lease directory, for the read-only `aidd leases` listing, and the
 * directories that couldn't be read, so an incomplete inspection never reads as "none held". */
export async function readFeatureLeaseClaims(
	projectDir: string,
): Promise<{ claims: FeatureLeaseClaimView[]; unreadable: string[] }> {
	const leaseDir = await resolveFeatureLeaseDir(projectDir);
	if (leaseDir === null) return { claims: [], unreadable: [] };
	const { entries, unreadable } = await allClaims(leaseDir);
	const claims: FeatureLeaseClaimView[] = [];
	for (const { claim } of entries) {
		const gone =
			claim.record !== null &&
			(await isProcessDefinitelyGone(claim.record.pid, claim.record.startId));
		claims.push({ name: claim.name, possiblyAlive: !gone, record: claim.record });
	}
	return { claims, unreadable };
}

/**
 * Every lease held by a run that may still be alive. Claims whose holder is definitively gone are
 * omitted, since the next contender removes them. Directive and skill runs use this to learn which
 * records another run is working on. Returns [] when there's no lease directory.
 */
export async function readActiveFeatureLeases(projectDir: string): Promise<FeatureLeaseRecord[]> {
	const records: FeatureLeaseRecord[] = [];
	for (const view of (await readFeatureLeaseClaims(projectDir)).claims) {
		if (view.possiblyAlive && view.record !== null) records.push(view.record);
	}
	return records.sort((left, right) => left.featureId.localeCompare(right.featureId));
}

/** Removes the claims of a run the web believes dead, but only those whose own holder is
 * definitively gone. The rest are kept and returned, so the caller can log them. Called from the
 * web's dead-run paths (activeRunSweep, activeRunReconcile and the heartbeat watcher). */
export async function reapRunFeatureLeases(
	projectDir: string,
	runId: string,
): Promise<{ kept: FeatureLeaseRecord[]; removed: number }> {
	const leaseDir = await resolveFeatureLeaseDir(projectDir);
	const result = { kept: [] as FeatureLeaseRecord[], removed: 0 };
	if (leaseDir === null) return result;
	for (const { claim, featureDir } of (await allClaims(leaseDir)).entries) {
		if (claim.record?.runId !== runId) continue;
		if (await deleteClaimIfHolderGone(featureDir, claim).catch(() => false)) result.removed++;
		else result.kept.push(claim.record);
	}
	return result;
}
