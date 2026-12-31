import { randomUUID } from 'node:crypto';
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { isProcessDefinitelyGone } from '../lib/processLiveness.ts';

/**
 * The claim files behind feature leases. Each contender writes its own uniquely named claim in the
 * feature's directory, so no step ever acts on "whatever is at this path": a claim is created by
 * its owner and deleted only by its owner, or by anyone after its own holder is definitively gone
 * (design note design-feature-lease-claims.md, revisions 1 to 7).
 */

export interface FeatureLeaseRecord {
	acquiredAt: string;
	featureId: string;
	pid: number;
	runId: string;
	/** The holder's process start identity, for telling a reused pid from its holder. */
	startId?: string;
}

export interface ClaimFile {
	/** The claim's own file name in its feature directory. */
	name: string;
	/** Null when the file can't be parsed: an unknown holder, treated as live. */
	record: FeatureLeaseRecord | null;
}

/** A directory listing failed for a reason other than ENOENT: whatever is there may be held. */
export class ClaimListingError extends Error {}

/** Filesystem-safe form of an id: lowercased, so ids that differ only by case share one lease. */
export function claimKey(value: string): string {
	return value.toLowerCase().replace(/[^a-z0-9._-]/g, '-');
}

export function isFsError(error: unknown, code: string): boolean {
	return (
		typeof error === 'object' && error !== null && (error as { code?: unknown }).code === code
	);
}

function parseClaim(raw: string): FeatureLeaseRecord | null {
	try {
		const parsed = JSON.parse(raw) as Partial<FeatureLeaseRecord>;
		if (typeof parsed.runId !== 'string' || typeof parsed.pid !== 'number') return null;
		return {
			acquiredAt: typeof parsed.acquiredAt === 'string' ? parsed.acquiredAt : '',
			featureId: typeof parsed.featureId === 'string' ? parsed.featureId : '',
			pid: parsed.pid,
			runId: parsed.runId,
			...(typeof parsed.startId === 'string' ? { startId: parsed.startId } : {}),
		};
	} catch {
		return null;
	}
}

/**
 * Writes a claim under a name nobody else will ever use: first as `<name>.<pid>.tmp`, then renamed,
 * so a listed claim is always complete. Returns the claim's file name.
 */
export async function writeClaim(featureDir: string, record: FeatureLeaseRecord): Promise<string> {
	const name = `${claimKey(record.runId)}.${String(record.pid)}.${randomUUID()}.json`;
	const tmp = join(featureDir, `${name}.${String(record.pid)}.tmp`);
	await writeFile(tmp, `${JSON.stringify(record, null, '\t')}\n`, {
		flag: 'wx',
		flush: true,
	});
	await rename(tmp, join(featureDir, name));
	return name;
}

/**
 * Every complete claim in a feature directory, and the names of `.tmp` files left by writers.
 * ENOENT means nothing is held, and gives []; any other listing error throws ClaimListingError,
 * because an unreadable directory may hold a live claim.
 */
export async function listClaims(
	featureDir: string,
): Promise<{ claims: ClaimFile[]; tmps: string[] }> {
	const names = await claimDirectoryNames(featureDir);
	const claims: ClaimFile[] = [];
	const tmps: string[] = [];
	for (const name of names) {
		if (name.endsWith('.tmp')) tmps.push(name);
		if (!name.endsWith('.json')) continue;
		const claim = await readClaimFile(featureDir, name);
		if (claim !== undefined) claims.push(claim);
	}
	return { claims, tmps };
}

/**
 * The names in a claim directory, as listClaims reads them.
 * @param featureDir - The claim directory.
 * @returns Its names; none when it doesn't exist, since then nothing is held.
 * @throws ClaimListingError for any other listing error.
 */
async function claimDirectoryNames(featureDir: string): Promise<string[]> {
	try {
		return await readdir(featureDir);
	} catch (err) {
		if (isFsError(err, 'ENOENT')) return [];
		throw new ClaimListingError(err instanceof Error ? err.message : String(err));
	}
}

/**
 * One listed claim file. An unreadable one is kept with a null record, since it may still be held.
 * @param featureDir - The claim directory.
 * @param name - The claim file's name.
 * @returns The claim, or undefined when it was removed between the listing and the read: its
 *   owner released it.
 */
async function readClaimFile(featureDir: string, name: string): Promise<ClaimFile | undefined> {
	let raw: null | string;
	try {
		raw = await readFile(join(featureDir, name), 'utf8');
	} catch (err) {
		if (isFsError(err, 'ENOENT')) return undefined;
		raw = null;
	}
	return { name, record: raw === null ? null : parseClaim(raw) };
}

/**
 * Deletes a claim not owned by the caller, by its exact name, only if its holder is definitively
 * gone at this moment: ESRCH, or a running pid whose start identity differs. Returns whether it was
 * deleted. A holder that may be alive keeps its claim, whatever the caller believed about its run.
 */
export async function deleteClaimIfHolderGone(
	featureDir: string,
	claim: ClaimFile,
): Promise<boolean> {
	if (claim.record === null) return false;
	if (!(await isProcessDefinitelyGone(claim.record.pid, claim.record.startId))) return false;
	await rm(join(featureDir, claim.name), { force: true });
	return true;
}

/** A writer's `.tmp` file names its pid; it is removed only once that pid gives ESRCH. */
export async function deleteTmpIfWriterGone(featureDir: string, name: string): Promise<void> {
	const pid = Number(/\.(\d+)\.tmp$/.exec(name)?.[1]);
	if (!Number.isInteger(pid) || !(await isProcessDefinitelyGone(pid, undefined))) return;
	await rm(join(featureDir, name), { force: true });
}
