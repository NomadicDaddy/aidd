import { acquireCheckoutLease, modeMayMutateCheckout } from 'aidd-shared/metadata/checkout-leases';

/** Another run holds the checkout this run would write to. */
export class CheckoutHeldError extends Error {}

/**
 * Takes the live checkout for a run that may write to it, before the run touches anything. Every
 * CLI run takes it: standalone ones, panel-launched children and pipeline children alike, so two
 * writers never share one checkout whichever features they picked
 * (audit-orchestrator-concurrency-1793600780). A run isolated in its own worktree has a checkout
 * nobody else writes to, and a read-only run writes nothing, so neither takes it.
 * @param input - The run and where it executes.
 * @param input.directiveReadonly - Whether a directive run promised to leave the project alone.
 * @param input.isolated - Whether the run executes in its own worktree.
 * @param input.mode - The run mode.
 * @param input.platform - The platform volume locality is judged for; tests inject it.
 * @param input.projectDir - The live checkout.
 * @param input.runId - The run's id.
 * @returns The lease's release, or undefined when no lease is needed.
 * @throws {CheckoutHeldError} When another run may still be writing to the checkout, or the lease
 * can't be held at all (a volume aidd can't prove local, every macOS volume among them).
 */
export async function holdCheckout(input: {
	directiveReadonly: boolean;
	isolated: boolean;
	mode: string;
	platform?: NodeJS.Platform;
	projectDir: string;
	runId: string;
}): Promise<(() => Promise<void>) | undefined> {
	if (input.isolated || !modeMayMutateCheckout(input.mode, input.directiveReadonly)) {
		return undefined;
	}
	const lease = await acquireCheckoutLease({
		executionDir: input.projectDir,
		pid: process.pid,
		...(input.platform === undefined ? {} : { platform: input.platform }),
		runId: input.runId,
	});
	if (lease.acquired) return lease.release;
	if (lease.holder !== null) {
		throw new CheckoutHeldError(
			`run ${lease.holder.runId} (pid ${String(lease.holder.pid)}) is writing to ${input.projectDir}. Wait for it to finish, or run with --worktree.`,
		);
	}
	const reason = lease.reason ?? 'its lease holder could not be identified';
	throw new CheckoutHeldError(
		`aidd can't hold the checkout lease for ${input.projectDir} (${reason}), so another run could write there at the same time. Run with --worktree to work in a checkout of its own.`,
	);
}
