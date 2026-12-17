import type { AiddMode } from 'aidd-shared/plan/types';

import { createCliActiveRunId } from 'aidd-shared/metadata/active-runs/locate';
import { acquireCheckoutLease, modeMayMutateCheckout } from 'aidd-shared/metadata/checkout-leases';
import { AGENT_RUN_ID_ENV } from 'aidd-shared/subprocess-env';
import { setTimeout as sleep } from 'node:timers/promises';

import { refuseNestedAgentRun } from './nested-run.ts';

/** Whether this run promised to leave the project alone, so it takes no checkout lease. A held
 * read-only directive didn't: it still writes the hold's pin and records. */
export function leavesProjectAlone(args: {
	directiveReadonly?: boolean;
	worktreeHold?: boolean;
}): boolean {
	return args.directiveReadonly === true && args.worktreeHold !== true;
}

/** One run's hold on the project's checkout, from before setup to the end of the run. */
export interface RunCheckout {
	/**
	 * After worktree setup a coding or held run writes only in its worktree until it finishes, so it
	 * gives the checkout back. An audit in a worktree still persists canonically, and a live-tree
	 * run writes there throughout: both keep it.
	 */
	afterWorktreeSetup: (plan: {
		mode: string;
		worktree?: { hold?: true } | undefined;
	}) => Promise<void>;
	/** Gives the checkout back; the run's outer finally calls it once. */
	release: () => Promise<void>;
	/**
	 * Takes it again for a worktree run's end-of-run writes, and keeps it until release(): after
	 * the merge-back, the run's summary and its log cleaning write the project too (Roger #46102).
	 */
	retake: RetakeCheckout;
	runId: string;
}

/**
 * Names the run and takes its checkout before setup writes anything, so the lease and the
 * heartbeat carry one id: the launcher's, or a new one for a bare CLI run.
 * @param plan - The run's mode and the project's own checkout.
 * @param plan.mode - The run mode.
 * @param plan.projectDir - The project's own checkout.
 * @param directiveReadonly - Whether a directive run promised to leave the project alone
 * (`leavesProjectAlone`).
 * @param externalRunId - The id the launcher gave this run, when there is one.
 * @returns The run's hold on the checkout.
 */
export async function beginRunCheckout(
	plan: { mode: string; projectDir: string },
	directiveReadonly: boolean,
	externalRunId: string | undefined,
): Promise<RunCheckout> {
	// A run that must not start at all is refused before anything is named or taken.
	refuseNestedAgentRun(plan.mode as AiddMode);
	const runId = externalRunId ?? createCliActiveRunId();
	// Agents this run starts carry its id beside the marker, so a nested start can name this run.
	process.env[AGENT_RUN_ID_ENV] = runId;
	const hold = { directiveReadonly, mode: plan.mode, projectDir: plan.projectDir, runId };
	let held = await holdCheckout(hold);
	const release = async (): Promise<void> => {
		const giveBack = held;
		held = undefined;
		await giveBack?.();
	};
	return {
		afterWorktreeSetup: async (setup) => {
			const isolated = setup.mode === 'coding' || setup.worktree?.hold === true;
			if (isolated && setup.worktree !== undefined) await release();
		},
		release,
		retake: async () => {
			held ??= await holdCheckout({ ...hold, waitMs: FINALIZE_WAIT_MS });
			// Kept until release(): the caller's own release is a no-op.
			return undefined;
		},
		runId,
	};
}

/** Re-takes the project's checkout for a worktree run's canonical finalization. */
export type RetakeCheckout = () => Promise<(() => Promise<void>) | undefined>;

/** A worktree run waits longer to finish than to start: its work is done and only the merge-back
 * is left, which parks rather than fails when the wait runs out. */
const FINALIZE_WAIT_MS = 10 * 60_000;

/**
 * Takes the project's checkout again for a worktree run's canonical writes (evidence, merge-back,
 * metadata write-back), which it gave up after setup (Roger #46102). When another writer keeps it
 * past the wait, the caller withholds the merge and preserves the worktree instead of writing.
 * @param retake - Re-takes the lease (a run that never gave it up re-enters its own claim). A
 * caller that supplies none gets "not held", so a missing retake never writes unleased.
 * @param worktreeDir - The run's worktree, named in the warning when it is preserved.
 * @returns Whether the checkout is held, with its release.
 */
export async function retakeCheckoutFor(
	retake: RetakeCheckout | undefined,
	worktreeDir: string,
): Promise<{ held: false } | { held: true; release: (() => Promise<void>) | undefined }> {
	if (retake === undefined) {
		console.warn(
			`[worktree] no checkout lease was supplied for finalization; only the run's ledger line will be written to the project; preserved worktree ${worktreeDir}.`,
		);
		return { held: false };
	}
	try {
		return { held: true, release: await retake() };
	} catch (err) {
		if (!(err instanceof CheckoutHeldError)) throw err;
		console.warn(
			`[worktree] ${err.message} Only the run's ledger line will be written to the project; preserved worktree ${worktreeDir} for a later merge.`,
		);
		return { held: false };
	}
}

/** Another run holds the checkout this run would write to. */
export class CheckoutHeldError extends Error {}

/** How long a run waits for another run that holds the checkout: long enough to outlast a worktree
 * run's setup, which holds it only while it scaffolds, never a live-tree writer's whole run. */
const DEFAULT_WAIT_MS = 60_000;
const POLL_MS = 500;

/**
 * Takes the project's checkout for a run that may write to it, before the run writes anything:
 * metadata setup, scaffolding and git init all write to the project's own checkout, whatever the
 * run does afterwards. Every CLI run takes it: standalone ones, panel-launched children and
 * pipeline children alike, so two writers never share one checkout whichever features they picked
 * (worktree-feature-leases clause 21). A coding run that then moves into its own worktree
 * releases it once that worktree is ready; a read-only run writes nothing and takes none.
 * @param input - The run and the checkout it would write to.
 * @param input.directiveReadonly - Whether a directive run promised to leave the project alone.
 * @param input.mode - The run mode.
 * @param input.platform - The platform volume locality is judged for; tests inject it.
 * @param input.projectDir - The project's own checkout.
 * @param input.runId - The run's id, as its heartbeat records it.
 * @param input.waitMs - How long to wait for a holder before refusing.
 * @returns The lease's release, or undefined when no lease is needed.
 * @throws {CheckoutHeldError} When another run still holds the checkout after the wait, or the
 * lease can't be held at all (a volume aidd can't prove local, every macOS volume among them).
 */
export async function holdCheckout(input: {
	directiveReadonly: boolean;
	mode: string;
	platform?: NodeJS.Platform;
	projectDir: string;
	runId: string;
	waitMs?: number;
}): Promise<(() => Promise<void>) | undefined> {
	if (!modeMayMutateCheckout(input.mode, input.directiveReadonly)) return undefined;
	const deadline = Date.now() + (input.waitMs ?? DEFAULT_WAIT_MS);
	for (;;) {
		const lease = await acquireCheckoutLease(checkoutLeaseRequest(input));
		if (lease.acquired) return lease.release;
		// A refusal with a reason (an unprovable volume, an unreadable lease folder) won't change by
		// waiting. A claim that couldn't be read names no holder and no reason: on Windows that is
		// usually one being deleted, so it is waited on like any other holder (Morticia #46109).
		if (lease.reason !== undefined) {
			throw new CheckoutHeldError(
				`aidd can't hold the checkout lease for ${input.projectDir} (${lease.reason}), so another run could write there at the same time, and this run won't start.`,
			);
		}
		if (Date.now() >= deadline) {
			throw new CheckoutHeldError(
				`${holderLabel(lease.holder)} is writing to ${input.projectDir}. Wait for it to finish, then start this run again.`,
			);
		}
		await sleep(POLL_MS);
	}
}

/**
 * The lease request for this run's checkout.
 * @param input - The run and its checkout.
 * @param input.platform - The platform volume locality is judged for, when injected.
 * @param input.projectDir - The project's own checkout.
 * @param input.runId - The run's id.
 * @returns What acquireCheckoutLease is given.
 */
function checkoutLeaseRequest(input: {
	platform?: NodeJS.Platform;
	projectDir: string;
	runId: string;
}): Parameters<typeof acquireCheckoutLease>[0] {
	return {
		executionDir: input.projectDir,
		pid: process.pid,
		...(input.platform === undefined ? {} : { platform: input.platform }),
		runId: input.runId,
	};
}

/**
 * The holder a refusal names, for the operator.
 * @param holder - The holding claim's record, or null when it couldn't be read.
 * @returns A phrase naming the run.
 */
function holderLabel(holder: { pid: number; runId: string } | null): string {
	return holder
		? `run ${holder.runId} (pid ${String(holder.pid)})`
		: 'a run aidd could not identify';
}
