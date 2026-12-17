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
 * - a worker needs its phase `P-R-G-<ppid>` (or `-<pid>`, the `bun test` process itself, which
 *   also covers a serial phase) and some holder `T-R-*` of the run.
 * Unproven, it re-lists until its wait runs out, then refuses. It never falls back to a fresh run
 * (Roger #102547). A token for another checkout is ignored, and that process starts fresh.
 */
import { type Endpoint, type EndpointListing, type EndpointPlatform } from './endpoints.ts';
import {
	listenUnique,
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

/** The run token the env carries for checkout `key`, if any. */
export function runTokenFor(env: NodeJS.ProcessEnv, key: string): string | undefined {
	const value = env[RUN_ENV];
	if (value === undefined) return undefined;
	const [envKey, token] = value.split(':');
	if (envKey !== key || token === undefined || !/^[0-9a-f]+$/.test(token)) return undefined;
	return token;
}

export async function admitToRun(input: AdmissionInput): Promise<Admission> {
	const token = runTokenFor(input.env, input.key);
	if (token === undefined) return { kind: 'fresh' };
	const member = await listenUnique(memberName(input.key, token, input.pid), input.platform);
	await input.hooks?.afterMemberListening?.();
	const sleep = input.sleep ?? ((ms: number) => Bun.sleep(ms));
	const deadline = performance.now() + input.waitMs;
	let last: RunEndpoint[] | undefined;
	for (;;) {
		const listing = await input.list();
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
	const phases = new Set([
		phaseName(input.key, token, gen, input.pid),
		phaseName(input.key, token, gen, input.ppid),
	]);
	if (!ofRun.some((e) => e.role === 'phase' && phases.has(e.name))) return undefined;
	return holders[0]?.pid;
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
