/**
 * How `bun run test` (scripts/run-tests.ts) owns its run
 * (remediation-20261217-test-run-lock-rewrite-race-clears-live-fixtures, plan r7).
 *
 * - Started by a holder (run-test-coverage.ts), it is admitted as that holder's delegate and keeps
 *   its member endpoint for the whole run. If the holder's `T` disappears, it takes over: it wins
 *   the lock for the same token, passes the cross-token listing check, then publishes its own `T`.
 *   A takeover resumes the run and does no new-run cleanup.
 * - Started directly, it takes the lock as a new run.
 * - Carrying this checkout's token without proof, it refuses (admission.ts).
 *
 * Each phase gets a fresh nonce G in its env, and run-tests listens on that phase's `P` once the
 * `bun test` process is spawned, so a pid reused from an earlier phase can never match.
 */
import { type Admission, PHASE_ENV, RUN_ENV } from './admission.ts';
import { currentEndpointPlatform, type Endpoint, listEndpoints } from './endpoints.ts';
import { phaseMarkName, type PhaseMarks } from './phase-marks.ts';
import {
	acquireRunLock,
	type HeldRun,
	holderName,
	listenUnique,
	newRunToken,
	phaseName,
	type RunAcquisition,
} from './run-lock.ts';

const HOLDER_WATCH_MS = 250;
const TAKEOVER_WINDOW_MS = 5_000;
const TAKEOVER_RETRY_MS = 100;

export interface RunOwnership {
	/** Why the run lost its holder and could not take over, once that has happened. */
	lostHolder(): string | undefined;
	/** A fresh phase nonce. */
	newPhase(): string;
	/** Listens on phase `gen`'s endpoint for the `bun test` process `pid`. */
	openPhase(gen: string, pid: number): Promise<Endpoint>;
	/** The env entries a phase's `bun test` needs to be admitted. */
	phaseEnv(gen: string): Record<string, string>;
	/** Stops watching, then releases whatever this process holds, member endpoint last. */
	release(): Promise<void>;
}

export interface OwnershipDeps {
	readonly acquire: (key: string, token?: string, member?: Endpoint) => Promise<RunAcquisition>;
	readonly admit: () => Promise<Admission>;
	readonly holderListed: (name: string) => Promise<boolean>;
	readonly key: string;
	/** This checkout's phase marks (phase-marks.ts). */
	readonly marks: PhaseMarks;
}

export type OwnershipResult =
	| { readonly kind: 'owned'; readonly ownership: RunOwnership }
	| { readonly kind: 'refused'; readonly reason: string };

export async function ownTestRun(deps: OwnershipDeps): Promise<OwnershipResult> {
	const admission = await deps.admit();
	if (admission.kind === 'refused') return admission;
	if (admission.kind === 'fresh') {
		const acquisition = await deps.acquire(deps.key);
		if (acquisition.kind === 'refused') return acquisition;
		const { run } = acquisition;
		return { kind: 'owned', ownership: ownership(deps, run.token, () => run.release()) };
	}
	return {
		kind: 'owned',
		ownership: delegatedOwnership(deps, admission.token, admission.member, admission.holderPid),
	};
}

/** The default dependencies: the real endpoints for checkout `key`, and its marks. */
export function realOwnershipDeps(
	key: string,
	admit: () => Promise<Admission>,
	marks: PhaseMarks,
): OwnershipDeps {
	const platform = currentEndpointPlatform();
	return {
		acquire: (k, token, member) => acquireRunLock(k, { member, platform, token }),
		admit,
		holderListed: async (name) => {
			const listing = await listEndpoints(platform);
			// A listing that cannot be read counts as held, so it never starts a takeover.
			return listing.kind === 'held' || listing.names.has(name);
		},
		key,
		marks,
	};
}

function ownership(
	deps: Pick<OwnershipDeps, 'key' | 'marks'>,
	token: string,
	release: () => Promise<void>,
	lostHolder: () => string | undefined = () => undefined,
): RunOwnership {
	return {
		lostHolder,
		newPhase: newRunToken,
		openPhase: (gen, pid) => openPhase(deps, token, gen, pid),
		phaseEnv: (gen) => ({ [PHASE_ENV]: gen, [RUN_ENV]: `${deps.key}:${token}` }),
		release,
	};
}

/**
 * Phase `gen`'s endpoint. Closing it closes the endpoint first and only then clears the phase's
 * mark, so no worker is ever admitted on a marked phase through its ppid (phase-marks.ts).
 */
async function openPhase(
	{ key, marks }: Pick<OwnershipDeps, 'key' | 'marks'>,
	token: string,
	gen: string,
	pid: number,
): Promise<Endpoint> {
	const endpoint = await listenUnique(phaseName(key, token, gen, pid), currentEndpointPlatform());
	return {
		close: async () => {
			await endpoint.close();
			marks.clear(phaseMarkName(key, token, gen));
		},
		name: endpoint.name,
	};
}

function delegatedOwnership(
	deps: OwnershipDeps,
	token: string,
	member: Endpoint,
	holderPid: number,
): RunOwnership {
	let takenOver: HeldRun | undefined;
	let lost: string | undefined;
	let watching: Promise<void> = Promise.resolve();
	const holder = holderName(deps.key, token, holderPid);
	// Each check queues behind the last, so a slow takeover is never started twice.
	const timer = setInterval(() => {
		watching = watching.then(async () => {
			if (takenOver !== undefined || lost !== undefined) return;
			if (await deps.holderListed(holder)) return;
			const outcome = await takeOver(deps, token, member);
			if (outcome.kind === 'held') takenOver = outcome.run;
			else
				lost = `the run's lock holder (${holder}) died and the takeover failed: ${outcome.reason}`;
		});
	}, HOLDER_WATCH_MS);
	timer.unref();
	const release = async (): Promise<void> => {
		clearInterval(timer);
		await watching;
		await takenOver?.release();
		await member.close();
	};
	return ownership(deps, token, release, () => lost);
}

/** Wins the lock for run `token` again, retrying while a competitor briefly holds it. */
async function takeOver(
	deps: OwnershipDeps,
	token: string,
	member: Endpoint,
): Promise<RunAcquisition> {
	const deadline = performance.now() + TAKEOVER_WINDOW_MS;
	for (;;) {
		const outcome = await deps
			.acquire(deps.key, token, member)
			.catch((err: unknown): RunAcquisition => ({ kind: 'refused', reason: String(err) }));
		if (outcome.kind === 'held' || performance.now() >= deadline) return outcome;
		await Bun.sleep(TAKEOVER_RETRY_MS);
	}
}
