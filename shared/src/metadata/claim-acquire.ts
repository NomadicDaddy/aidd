/**
 * The claim protocol a feature lease and a checkout lease share: write an own claim, keep it only
 * while no foreign claim there may still be alive, and back off and retry when one is.
 */
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import {
	type ClaimFile,
	ClaimListingError,
	deleteClaimIfHolderGone,
	deleteTmpIfWriterGone,
	type FeatureLeaseRecord,
	isFsError,
	listClaims,
	writeClaim,
} from './feature-lease-claims.ts';

export type FeatureLeaseAttempt =
	| { acquired: false; holder: FeatureLeaseRecord | null; reason?: string }
	| { acquired: true; warning?: string };

/** The first attempt plus two retries: two contenders arriving together both back off. */
const ACQUIRE_ROUNDS = 3;

/**
 * What a write meets when a neighbour's release pruned the empty folder between this attempt's
 * mkdir and its write: ENOENT once the folder is gone, EPERM or EACCES while Windows still holds
 * it pending delete (Morticia #104245). Only the mkdir and the claim file's open can meet it: by
 * the rename, the claim's .tmp keeps the folder from being pruned.
 */
const PRUNED_FOLDER_CODES = ['ENOENT', 'EPERM', 'EACCES'];
const PRUNED_FOLDER_SYSCALLS = ['mkdir', 'open'];

function metPrunedFolder(err: unknown): boolean {
	const syscall = (err as { syscall?: unknown } | null)?.syscall;
	return (
		typeof syscall === 'string' &&
		PRUNED_FOLDER_SYSCALLS.includes(syscall) &&
		PRUNED_FOLDER_CODES.some((code) => isFsError(err, code))
	);
}

const isOwn = (record: FeatureLeaseRecord | null, owner: FeatureLeaseRecord): boolean =>
	record !== null && record.runId === owner.runId && record.pid === owner.pid;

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
			mine = await writeIntoFolder(featureDir, owner, round === ACQUIRE_ROUNDS - 1);
			if (mine === undefined) continue;
			const { claims, tmps } = await listClaims(featureDir);
			const kept = await liveForeignClaim(featureDir, claims, mine, owner);
			for (const tmp of tmps) await deleteTmpIfWriterGone(featureDir, tmp).catch(() => {});
			if (kept === null) return { acquired: true };
			holder = kept.holder;
			await rm(join(featureDir, mine), { force: true });
		} catch (err) {
			return await abandonAttempt(featureDir, mine, err);
		}
	}
	return { acquired: false, holder };
}

/**
 * Makes the claim directory and writes the owner's claim into it. A releasing run prunes empty
 * claim directories, so one can vanish between the two steps; that costs this attempt one round.
 * @param featureDir - The claim directory.
 * @param owner - The record to write.
 * @param lastRound - Whether this is the attempt's last round, where the error is thrown instead.
 * @returns The claim's file name, or undefined when the directory went before the write.
 */
async function writeIntoFolder(
	featureDir: string,
	owner: FeatureLeaseRecord,
	lastRound: boolean,
): Promise<string | undefined> {
	try {
		await mkdir(featureDir, { recursive: true });
		return await writeClaim(featureDir, owner);
	} catch (err) {
		if (lastRound || !metPrunedFolder(err)) throw err;
		return undefined;
	}
}

/**
 * The first claim other than `mine` that may still be alive, after deleting the owner's own
 * leftovers and any claim whose holder is gone.
 * @param featureDir - The claim directory.
 * @param claims - Its claims.
 * @param mine - This attempt's own claim.
 * @param owner - This attempt's record.
 * @returns The live claim's holder, or null when none keeps the directory.
 */
async function liveForeignClaim(
	featureDir: string,
	claims: ClaimFile[],
	mine: string,
	owner: FeatureLeaseRecord,
): Promise<{ holder: FeatureLeaseRecord | null } | null> {
	for (const claim of claims) {
		if (claim.name === mine) continue;
		// An own claim from an earlier failed attempt is the owner's to delete.
		if (isOwn(claim.record, owner)) {
			await rm(join(featureDir, claim.name), { force: true });
			continue;
		}
		if (await deleteClaimIfHolderGone(featureDir, claim)) continue;
		return { holder: claim.record };
	}
	return null;
}

/**
 * An attempt that threw: its own claim is taken back, and an unreadable directory, which may hold
 * a live claim, is reported held, never empty.
 * @param featureDir - The claim directory.
 * @param mine - This attempt's claim, when it wrote one.
 * @param err - What the attempt threw.
 * @returns The refused attempt for an unreadable directory.
 * @throws The error itself otherwise.
 */
async function abandonAttempt(
	featureDir: string,
	mine: string | undefined,
	err: unknown,
): Promise<FeatureLeaseAttempt> {
	if (mine !== undefined) {
		await rm(join(featureDir, mine), { force: true }).catch(() => {});
	}
	if (err instanceof ClaimListingError) {
		return {
			acquired: false,
			holder: null,
			reason: `lease directory unreadable: ${err.message}`,
		};
	}
	throw err;
}
