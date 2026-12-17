// The claim that keeps two writers off one project's `.aidd` files. A record edit reads a file and
// writes it back, and publishing a held run checks each file and then replaces it. Either would lose
// the other's write if they overlapped, so each holds this claim for its whole read and write. It is
// held for moments, unlike the checkout lease a run keeps, so a panel edit never waits for a run.
//
// It binds only writers that take it: an editor, or an agent writing a file directly, does not.

import { setTimeout as sleep } from 'node:timers/promises';

import { acquireMetadataWriteClaim, type CheckoutLease } from './checkout-leases.ts';

const WAIT_MS = 15_000;
const RETRY_MS = 50;

/** Another writer kept the claim for the whole wait. Nothing was written. */
export class MetadataWriteBusyError extends Error {}

type HeldClaim = Extract<CheckoutLease, { acquired: true }>;

function busyError({ holder, reason }: Extract<CheckoutLease, { acquired: false }>): Error {
	const why = reason ?? `process ${holder?.pid ?? 'unknown'}`;
	return new MetadataWriteBusyError(
		`another writer is changing this project's records (${why}); try again`,
	);
}

async function waitForClaim(projectDir: string, waitMs: number): Promise<HeldClaim | undefined> {
	const deadline = Date.now() + waitMs;
	const request = {
		executionDir: projectDir,
		pid: process.pid,
		runId: `metadata-${crypto.randomUUID()}`,
	};
	for (;;) {
		const claim = await acquireMetadataWriteClaim(request);
		if (claim === 'unneeded') return undefined;
		if (claim.acquired) return claim;
		if (Date.now() >= deadline) throw busyError(claim);
		await sleep(RETRY_MS);
	}
}

/**
 * Run one read and write of a project's `.aidd` files with no other claiming writer in between. Not
 * re-entrant.
 * @param projectDir - The project whose files are written.
 * @param work - The read and the write, together.
 * @param waitMs - How long to wait for another writer to finish.
 * @returns What `work` returns.
 * @throws {MetadataWriteBusyError} When another writer still holds the claim after the wait.
 */
export async function withMetadataWriteClaim<T>(
	projectDir: string,
	work: () => Promise<T>,
	waitMs: number = WAIT_MS,
): Promise<T> {
	const claim = await waitForClaim(projectDir, waitMs);
	try {
		return await work();
	} finally {
		await claim?.release();
	}
}
