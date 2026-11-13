import { createCliActiveRunId } from 'aidd-shared/metadata/active-runs/locate';
import { acquireCheckoutLease, modeMayMutateCheckout } from 'aidd-shared/metadata/checkout-leases';
import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Names the run and takes its checkout before setup writes anything, so the lease and the
 * heartbeat carry one id: the launcher's, or a new one for a bare CLI run.
 * @param plan - The run's mode and the project's own checkout.
 * @param plan.mode - The run mode.
 * @param plan.projectDir - The project's own checkout.
 * @param directiveReadonly - Whether a directive run promised to leave the project alone.
 * @param externalRunId - The id the launcher gave this run, when there is one.
 * @returns The run id and the lease's release (undefined when no lease is needed).
 */
export async function beginRunCheckout(
	plan: { mode: string; projectDir: string },
	directiveReadonly: boolean,
	externalRunId: string | undefined,
): Promise<{ release: (() => Promise<void>) | undefined; runId: string }> {
	const runId = externalRunId ?? createCliActiveRunId();
	const release = await holdCheckout({
		directiveReadonly,
		mode: plan.mode,
		projectDir: plan.projectDir,
		runId,
	});
	return { release, runId };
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
 * (audit-orchestrator-concurrency-1793600780). A coding run that then moves into its own worktree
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
		const lease = await acquireCheckoutLease({
			executionDir: input.projectDir,
			pid: process.pid,
			...(input.platform === undefined ? {} : { platform: input.platform }),
			runId: input.runId,
		});
		if (lease.acquired) return lease.release;
		if (lease.holder === null) {
			const reason = lease.reason ?? 'its lease holder could not be identified';
			throw new CheckoutHeldError(
				`aidd can't hold the checkout lease for ${input.projectDir} (${reason}), so another run could write there at the same time, and this run won't start.`,
			);
		}
		if (Date.now() >= deadline) {
			throw new CheckoutHeldError(
				`run ${lease.holder.runId} (pid ${String(lease.holder.pid)}) is writing to ${input.projectDir}. Wait for it to finish, then start this run again.`,
			);
		}
		await sleep(POLL_MS);
	}
}
