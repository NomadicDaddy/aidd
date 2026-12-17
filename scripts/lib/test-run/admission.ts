/**
 * Admission of a process to the test run that started it (criteria 4 and 5 of
 * remediation-20261217-test-run-lock-rewrite-race-clears-live-fixtures, plan r7).
 *
 * The run's holder puts `AIDD_TEST_RUN=<key>:<token>` in the env of what it starts, and run-tests
 * adds `AIDD_TEST_RUN_PHASE=<G>` for each phase. A token only ever restricts: a process whose
 * token names this checkout never takes the lock and never sweeps, whatever else happens. It opens
 * its own member endpoint first, then is admitted only while the OS lists the endpoints that prove
 * its delegation:
 * - a delegate (run-tests under coverage) needs its parent's holder `T-R-<ppid>`;
 * - a worker needs some holder `T-R-*` of the run and its phase: either `P-R-G-<pid>` (it is the
 *   phase's `bun test` process, as in a serial or one-file phase), or `P-R-G-<ppid>` while its
 *   parent has no member `M-R-<ppid>`.
 * That last condition tells Bun's own parallel workers from a `bun test` that a test body starts
 * (same nonce, its ppid the phase's pid). Bun's coordinator spawns workers and never loads the
 * preload, so it never opens a member; a phase process that runs tests itself loads the preload,
 * which opens its member before any test body runs (Roger #102582). An env marker could not carry
 * this: `Bun.spawn` without `env` passes the env as it was at startup.
 * Unproven, it re-lists until its wait runs out, then refuses. It never falls back to a fresh run
 * (Roger #102547). A token for another checkout is ignored, and that process starts fresh; a marker
 * for this checkout whose token is malformed refuses (Roger #102582).
 */
import { type Endpoint, type EndpointListing, type EndpointPlatform } from './endpoints.ts';
import {
	listenUnique,
	listOrHeld,
	memberName,
	phaseName,
	type RunEndpoint,
	runEndpointsOf,
} from './run-lock.ts';

export const RUN_ENV = 'AIDD_TEST_RUN';
export const PHASE_ENV = 'AIDD_TEST_RUN_PHASE';

export type AdmissionRole = 'delegate' | 'worker';

export type Admission =
	| {
			readonly holderPid: number;
			readonly kind: 'admitted';
			readonly member: Endpoint;
			readonly token: string;
	  }
	| { readonly kind: 'fresh' }
	| { readonly kind: 'refused'; readonly reason: string };

export interface AdmissionInput {
	readonly env: NodeJS.ProcessEnv;
	readonly hooks?: { readonly afterMemberListening?: () => Promise<void> };
	readonly key: string;
	readonly list: () => Promise<EndpointListing>;
	readonly pid: number;
	readonly platform: EndpointPlatform;
	readonly ppid: number;
	readonly role: AdmissionRole;
	readonly sleep?: (ms: number) => Promise<void>;
	/** How long an unproven delegation is re-listed before the process refuses. */
	readonly waitMs: number;
}

const RELIST_INTERVAL_MS = 100;

export type RunMarker =
	| { readonly kind: 'malformed'; readonly value: string }
	| { readonly kind: 'none' }
	| { readonly kind: 'token'; readonly token: string };

/** What the env's run marker says about checkout `key`: nothing, a token, or a malformed value. */
export function runMarkerFor(env: NodeJS.ProcessEnv, key: string): RunMarker {
	const value = env[RUN_ENV];
	if (value === undefined) return { kind: 'none' };
	const separator = value.indexOf(':');
	if (separator === -1 || value.slice(0, separator) !== key) return { kind: 'none' };
	const token = value.slice(separator + 1);
	return /^[0-9a-f]{16}$/.test(token) ? { kind: 'token', token } : { kind: 'malformed', value };
}

/** The run token the env carries for checkout `key`, if it carries a valid one. */
export function runTokenFor(env: NodeJS.ProcessEnv, key: string): string | undefined {
	const marker = runMarkerFor(env, key);
	return marker.kind === 'token' ? marker.token : undefined;
}

export async function admitToRun(input: AdmissionInput): Promise<Admission> {
	const marker = runMarkerFor(input.env, input.key);
	if (marker.kind === 'none') return { kind: 'fresh' };
	if (marker.kind === 'malformed') {
		return {
			kind: 'refused',
			reason: `the test-run marker ${RUN_ENV}=${marker.value} is malformed`,
		};
	}
	const { token } = marker;
	const member = await listenUnique(memberName(input.key, token, input.pid), input.platform);
	await input.hooks?.afterMemberListening?.();
	const sleep = input.sleep ?? ((ms: number) => Bun.sleep(ms));
	const deadline = performance.now() + input.waitMs;
	let last: RunEndpoint[] | undefined;
	for (;;) {
		const listing = await listOrHeld(input.list);
		if (listing.kind === 'listed') {
			last = runEndpointsOf(listing.names, input.key).filter((e) => e.token === token);
			const holderPid = proofOf(input, token, last);
			if (holderPid !== undefined) return { holderPid, kind: 'admitted', member, token };
		}
		if (performance.now() >= deadline) break;
		await sleep(RELIST_INTERVAL_MS);
	}
	await member.close();
	return { kind: 'refused', reason: refusalReason(input, token, last) };
}

/** The holder pid that admits this process, or undefined while its delegation is unproven. */
function proofOf(input: AdmissionInput, token: string, ofRun: RunEndpoint[]): number | undefined {
	const holders = ofRun.filter((e) => e.role === 'holder');
	if (input.role === 'delegate') return holders.find((e) => e.pid === input.ppid)?.pid;
	const gen = input.env[PHASE_ENV];
	if (gen === undefined) return undefined;
	const listed = (pid: number): boolean =>
		ofRun.some((e) => e.role === 'phase' && e.name === phaseName(input.key, token, gen, pid));
	const ownPhase = listed(input.pid);
	const workerOfPhase = listed(input.ppid) && !parentIsMember(input, ofRun);
	return ownPhase || workerOfPhase ? holders[0]?.pid : undefined;
}

/** Whether this process's parent is a member of the run: a test process, not Bun's coordinator. */
function parentIsMember(input: AdmissionInput, ofRun: RunEndpoint[]): boolean {
	return ofRun.some((e) => e.role === 'member' && e.pid === input.ppid);
}

function refusalReason(
	input: AdmissionInput,
	token: string,
	ofRun: RunEndpoint[] | undefined,
): string {
	if (ofRun === undefined) {
		return `the test-run endpoints could not be read, so this process cannot prove it belongs to run ${token}`;
	}
	const parentInRun = ofRun.some((e) => e.role !== 'holder' && e.pid === input.ppid);
	if (parentInRun) {
		return (
			`this is a test run started inside run ${token} of the same checkout, which already owns ` +
			'its fixtures. Run nested suites in another checkout.'
		);
	}
	return `run ${token} lost its lock holder before this process was admitted; that run has failed`;
}
