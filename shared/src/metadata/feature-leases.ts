// Cross-worktree feature leases. Concurrent runs against one project, each possibly in its own
// linked worktree, coordinate feature selection through claim files under git's COMMON directory
// (`git rev-parse --git-common-dir`), which every linked worktree shares:
// <common>/aidd-feature-leases/<feature key>/<runId>.<pid>.<uuid>.json.
//
// A contender writes its own claim, then lists the feature's directory, and holds the lease only if
// no foreign claim there may still be alive. Otherwise it removes its claim and backs off. No step
// ever acts on whatever happens to be at a shared path, so the reclaim race the audit found
// (audit-orchestrator-concurrency-1793600780) has no window left. A foreign claim is deleted only
// when its holder is definitively gone (ESRCH, or a reused pid), by whoever looks: a contender, or
// the web's dead-run reap. The web can be wrong about a run without deleting a live claim.
//
// In-process release happens in the orchestrator's terminal writeRunSummary. A hard process death
// is cleared by the next contender or by the web reap, once the holder's pid is gone.

import type { Dirent } from 'node:fs';

import { mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { gitExecutable } from '../lib/executables.ts';
import { isProcessDefinitelyGone } from '../lib/processLiveness.ts';
import { readProcessEntry } from '../lib/processTable.ts';
import { volumeLocalityRefusal } from '../lib/volumeLocality.ts';
import { buildProjectCommandEnv } from '../subprocess-env.ts';
import {
	type ClaimFile,
	claimKey,
	ClaimListingError,
	deleteClaimIfHolderGone,
	deleteTmpIfWriterGone,
	type FeatureLeaseRecord,
	isFsError,
	listClaims,
	writeClaim,
} from './feature-lease-claims.ts';

export type { FeatureLeaseRecord } from './feature-lease-claims.ts';

export type FeatureLeaseAttempt =
	| { acquired: false; holder: FeatureLeaseRecord | null; reason?: string }
	| { acquired: true; warning?: string };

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
/** The first attempt plus two retries: two contenders arriving together both back off. */
const ACQUIRE_ROUNDS = 3;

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

const isOwn = (record: FeatureLeaseRecord | null, owner: FeatureLeaseRecord): boolean =>
	record !== null && record.runId === owner.runId && record.pid === owner.pid;

export function createFeatureLeaseService(input: {
	pid: number;
	projectDir: string;
	runId: string;
}): FeatureLeaseService {
	let leaseDirPromise: Promise<null | string> | undefined;
	let refusalPromise: Promise<string | undefined> | undefined;
	let startIdPromise: Promise<string | undefined> | undefined;
	// Reentrancy is what this service acquired, never what happens to be on disk: an own claim left
	// behind by a failed attempt must not read as held (Morticia #40150).
	const held = new Set<string>();
	const warnings = new Set<string>();
	const leaseDir = (): Promise<null | string> =>
		(leaseDirPromise ??= resolveFeatureLeaseDir(input.projectDir));
	return {
		async acquire(featureId: string): Promise<FeatureLeaseAttempt> {
			const dir = await leaseDir();
			if (dir === null) return { acquired: true };
			const key = claimKey(featureId);
			if (held.has(key)) return { acquired: true };
			// The common directory itself exists; the lease directory under it may not yet.
			const refusal = await (refusalPromise ??= volumeLocalityRefusal(dirname(dir)));
			if (refusal !== undefined) return { acquired: false, holder: null, reason: refusal };
			const startId = await (startIdPromise ??= readOwnStartId(input.pid));
			const owner: FeatureLeaseRecord = {
				acquiredAt: new Date().toISOString(),
				featureId,
				pid: input.pid,
				runId: input.runId,
				...(startId === undefined ? {} : { startId }),
			};
			const attempt = await acquireClaim(join(dir, key), owner);
			if (attempt.acquired) held.add(key);
			if (attempt.acquired && startId === undefined) {
				const warning = `feature lease: this run's start identity (pid ${String(input.pid)}) couldn't be read, so its claim can't be told from a reused pid`;
				warnings.add(warning);
				return { acquired: true, warning };
			}
			return attempt;
		},
		async releaseAll(): Promise<void> {
			held.clear();
			const dir = await leaseDir();
			if (dir === null) return;
			for (const { claim, featureDir } of (await allClaims(dir)).entries) {
				if (claim.record?.runId !== input.runId || claim.record.pid !== input.pid) continue;
				await rm(join(featureDir, claim.name), { force: true }).catch(() => {});
			}
		},
		warnings: () => [...warnings],
	};
}

/**
 * Holds the claim directory for an owner when no foreign claim there may still be alive. The
 * checkout lease shares this protocol with feature leases.
 * @param featureDir - The claim directory: one feature's, or one checkout's.
 * @param owner - The record this attempt writes as its claim.
 * @returns Whether the owner holds it, and otherwise the holder that kept it.
 */
export async function acquireClaim(
	featureDir: string,
	owner: FeatureLeaseRecord,
): Promise<FeatureLeaseAttempt> {
	let holder: FeatureLeaseRecord | null = null;
	for (let round = 0; round < ACQUIRE_ROUNDS; round++) {
		if (round > 0) await sleep(20 + Math.floor(Math.random() * 60));
		let mine: string | undefined;
		try {
			await mkdir(featureDir, { recursive: true });
			mine = await writeClaim(featureDir, owner);
			const { claims, tmps } = await listClaims(featureDir);
			let lost = false;
			for (const claim of claims) {
				if (claim.name === mine) continue;
				// An own claim from an earlier failed attempt is the owner's to delete.
				if (isOwn(claim.record, owner)) {
					await rm(join(featureDir, claim.name), { force: true });
					continue;
				}
				if (await deleteClaimIfHolderGone(featureDir, claim)) continue;
				lost = true;
				holder = claim.record;
				break;
			}
			for (const tmp of tmps) await deleteTmpIfWriterGone(featureDir, tmp).catch(() => {});
			if (!lost) return { acquired: true };
			await rm(join(featureDir, mine), { force: true });
		} catch (err) {
			// Every exit that doesn't acquire takes this attempt's own claim back with it.
			if (mine !== undefined) {
				await rm(join(featureDir, mine), { force: true }).catch(() => {});
			}
			// An unreadable directory may hold a live claim: report it held, never empty.
			if (err instanceof ClaimListingError) {
				return {
					acquired: false,
					holder: null,
					reason: `lease directory unreadable: ${err.message}`,
				};
			}
			throw err;
		}
	}
	return { acquired: false, holder };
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
