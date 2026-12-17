// Checkout leases. A feature lease keeps two runs off one feature; it says nothing about the source
// files, index and git baseline that two writers in one checkout share. A run that may write to the
// checkout it executes in holds this lease for its whole life, so a standalone CLI run, a
// panel-launched child and another CLI run never write to one checkout together, whatever features
// they picked (worktree-feature-leases clause 21). Standalone CLI runs still take no
// managed capacity: the lease is about the checkout, not the ceilings.
//
// The lease is keyed by the checkout's own git directory (`git rev-parse --absolute-git-dir`). Each
// linked worktree has its own, so isolated worktrees stay independently eligible; projects that
// share one repository share its index and so share one lease. Without git, the lease lives in the
// project's `.aidd/checkout-lease`.
//
// Claims are feature-lease claim files: each is deleted by its owner, or by anyone once its holder
// is definitively gone, so a hard death is recovered by the next contender.

import { mkdir, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import { gitExecutable } from '../lib/executables.ts';
import { isProcessDefinitelyGone } from '../lib/processLiveness.ts';
import { volumeLocalityRefusal } from '../lib/volumeLocality.ts';
import { buildProjectCommandEnv } from '../subprocess-env.ts';
import { acquireClaim } from './claim-acquire.ts';
import {
	type ClaimFile,
	ClaimListingError,
	type FeatureLeaseRecord,
	listClaims,
} from './feature-lease-claims.ts';
import { readOwnStartId } from './feature-leases.ts';

const LEASE_DIR_NAME = 'aidd-checkout-lease';
/** The feature id every checkout claim carries; the record shape is the feature lease's. */
export const CHECKOUT_CLAIM_ID = 'checkout';
/** The feature id an in-run records apply claim carries. */
const RECORDS_APPLY_CLAIM_ID = 'records-apply';
/** The feature id a metadata write claim carries. */
const METADATA_WRITE_CLAIM_ID = 'metadata-write';

/**
 * Modes whose child writes to the checkout it runs in. `director` runs in its own data folder, and
 * a directive is decided per launch: a review-only one (`--directive-readonly`) mutates nothing.
 */
const MUTATING_MODES: ReadonlySet<string> = new Set([
	'audit',
	'coding',
	'interview',
	'todo',
	'triumvirate',
	'validate',
]);

/**
 * Whether a run of this mode may write to the checkout it executes in.
 * @param mode - The run mode.
 * @param directiveReadonly - Whether a directive run promised to leave the project alone.
 * @returns True when the run may mutate its checkout.
 */
export function modeMayMutateCheckout(mode: string, directiveReadonly: boolean): boolean {
	if (mode === 'directive') return !directiveReadonly;
	return MUTATING_MODES.has(mode);
}

// The lease directory under the checkout's own git directory, or undefined when it isn't a git
// checkout (or git is missing from PATH: Bun.spawn throws ENOENT).
async function gitLeaseDir(executionDir: string): Promise<string | undefined> {
	try {
		const proc = Bun.spawn(
			[gitExecutable(), '-C', executionDir, 'rev-parse', '--absolute-git-dir'],
			{
				env: buildProjectCommandEnv(),
				stderr: 'pipe',
				stdout: 'pipe',
				windowsHide: true,
			},
		);
		const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
		const gitDir = stdout.trim();
		if (code === 0 && gitDir !== '') return join(gitDir, LEASE_DIR_NAME);
	} catch {
		// Not a git checkout we can ask about.
	}
	return undefined;
}

/**
 * The lease directory for one checkout: under its own git directory, or `.aidd/checkout-lease`
 * when git can't name one.
 * @param executionDir - The directory the run writes in.
 * @returns The claim directory for that checkout.
 */
export async function resolveCheckoutLeaseDir(executionDir: string): Promise<string> {
	return (
		(await gitLeaseDir(executionDir)) ?? join(resolve(executionDir), '.aidd', 'checkout-lease')
	);
}

export type CheckoutLease =
	| { acquired: false; holder: FeatureLeaseRecord | null; reason?: string }
	| { acquired: true; release: () => Promise<void> };

/**
 * Takes the checkout for one run. On a volume whose locality can't be proven (every macOS volume),
 * a holder's liveness can't be judged, so the lease is refused with the reason, as a feature lease
 * is: running unleased there would let two writers share the checkout (Morticia #46073).
 * @param input - The checkout and the run claiming it.
 * @param input.executionDir - The directory the run writes in.
 * @param input.pid - The run's process id.
 * @param input.platform - The platform locality is judged for; tests inject it.
 * @param input.runId - The run's id.
 * @returns The held lease and its release, or the holder (or reason) that kept it.
 */
export async function acquireCheckoutLease(input: {
	executionDir: string;
	pid: number;
	platform?: NodeJS.Platform;
	runId: string;
}): Promise<CheckoutLease> {
	const dir = await resolveCheckoutLeaseDir(input.executionDir);
	return acquireIn(dir, CHECKOUT_CLAIM_ID, input);
}

/**
 * Takes the claim an `aidd records` apply holds inside its own run (records-command-in-aidd-runs).
 * It sits beside the checkout lease, not in it: the run keeps its lease throughout, and this claim
 * only keeps a second apply out. A dead holder's claim is removed by the next contender by its own
 * file name, as a lease claim is, so a replacement claim is never touched.
 * @param input - The checkout and the apply claiming it.
 * @param input.executionDir - The directory the run writes in.
 * @param input.pid - The apply's process id.
 * @param input.runId - The apply's own id.
 * @returns The held claim and its release, or the holder (or reason) that kept it.
 */
export async function acquireRecordsApplyClaim(input: {
	executionDir: string;
	pid: number;
	runId: string;
}): Promise<CheckoutLease> {
	const dir = `${await resolveCheckoutLeaseDir(input.executionDir)}-records-apply`;
	return acquireIn(dir, RECORDS_APPLY_CLAIM_ID, input);
}

/**
 * Tries once for the claim metadata-write-claim.ts holds around one read and write of `.aidd`.
 * It is unneeded where no held run can be published: without git, and on a volume where no run can
 * take the checkout lease.
 * @param input - The checkout and the writer claiming it.
 * @param input.executionDir - The project whose metadata is written.
 * @param input.pid - The writer's process id.
 * @param input.runId - This write's own id.
 * @returns The claim and its release, the holder that kept it, or `unneeded`.
 */
export async function acquireMetadataWriteClaim(input: {
	executionDir: string;
	pid: number;
	runId: string;
}): Promise<'unneeded' | CheckoutLease> {
	const lease = await gitLeaseDir(input.executionDir);
	if (lease === undefined || (await volumeLocalityRefusal(dirname(lease))) !== undefined)
		return 'unneeded';
	return acquireIn(`${lease}-metadata-write`, METADATA_WRITE_CLAIM_ID, input);
}

async function acquireIn(
	dir: string,
	featureId: string,
	input: { pid: number; platform?: NodeJS.Platform; runId: string },
): Promise<CheckoutLease> {
	// A project without git may not have its `.aidd` folder yet; locality is judged on a real path.
	await mkdir(dirname(dir), { recursive: true }).catch(() => {});
	const refusal = await volumeLocalityRefusal(dirname(dir), input.platform);
	if (refusal !== undefined) return { acquired: false, holder: null, reason: refusal };
	const startId = await readOwnStartId(input.pid);
	const attempt = await acquireClaim(dir, {
		acquiredAt: new Date().toISOString(),
		featureId,
		pid: input.pid,
		runId: input.runId,
		...(startId === undefined ? {} : { startId }),
	});
	if (!attempt.acquired) return attempt;
	return { acquired: true, release: () => releaseOwnClaims(dir, input) };
}

/**
 * The parsed claims on a checkout's lease. A listing that fails throws, so a caller proving a run
 * holds the lease can never read an unreadable directory as proof.
 * @param executionDir - The checkout to ask about.
 * @returns Every readable claim record.
 */
export async function checkoutLeaseHolders(executionDir: string): Promise<FeatureLeaseRecord[]> {
	const { claims } = await listClaims(await resolveCheckoutLeaseDir(executionDir));
	return claims.flatMap((claim) => (claim.record === null ? [] : [claim.record]));
}

async function releaseOwnClaims(dir: string, owner: { pid: number; runId: string }): Promise<void> {
	try {
		for (const claim of (await listClaims(dir)).claims) {
			if (claim.record?.runId !== owner.runId || claim.record.pid !== owner.pid) continue;
			await rm(join(dir, claim.name), { force: true }).catch(() => {});
		}
	} catch {
		// Best-effort: a claim left behind is removed by the next contender once this pid is gone.
	}
}

/**
 * Whether another run may be writing to this checkout: a claim whose holder isn't definitively
 * gone, or a claim directory that can't be listed (whatever is there may be held).
 * @param executionDir - The checkout to ask about.
 * @returns True when a writer may hold it.
 */
export async function checkoutMayBeHeld(executionDir: string): Promise<boolean> {
	const dir = await resolveCheckoutLeaseDir(executionDir);
	let claims: ClaimFile[];
	try {
		({ claims } = await listClaims(dir));
	} catch (err) {
		if (err instanceof ClaimListingError) return true;
		throw err;
	}
	for (const claim of claims) {
		if (claim.record === null) return true;
		if (!(await isProcessDefinitelyGone(claim.record.pid, claim.record.startId))) return true;
	}
	return false;
}
