/**
 * The test-run lock as OS-held endpoints
 * (remediation-20261217-test-run-lock-rewrite-race-clears-live-fixtures, plan r7: Roger #102551,
 * Morticia #102552).
 *
 * For a checkout key K and a run token R:
 * - `L` = `aidd-test-run-K` is the lock. One process holds it.
 * - `T` = `aidd-test-run-K-t-R-<pid>` says R's lock holder is alive.
 * - `M` = `aidd-test-run-K-m-R-<pid>` is one process of R, opened before it touches anything.
 * - `P` = `aidd-test-run-K-p-R-<G>-<pid>` is phase G's `bun test` process.
 *
 * Order: an acquirer wins `L`, then opens its own `M` (a takeover passes the `M` it already holds),
 * then lists the endpoints and refuses while any endpoint of K with another token is listed (a
 * failed listing refuses too), and only then publishes `T`. A fresh acquirer opens `M` only after
 * winning `L`, so the loser of a race, or the orphan sweep probing this key, never shows a member
 * that would make the winner refuse (Morticia #102581). Release closes `T`, then `L`, then `M`.
 * Any failure after `L` is won gives back `L` and its own `M`, never a borrowed one. A crash frees
 * them in no fixed order, which the listing check covers: names never recur, so a dead holder's
 * `T` is either listed (and refused) or gone for good.
 */
import { randomBytes } from 'node:crypto';

import {
	currentEndpointPlatform,
	type Endpoint,
	endpointAnswers,
	type EndpointListing,
	type EndpointPlatform,
	listEndpoints,
	listenEndpoint,
	macEndpointDir,
} from './endpoints.ts';

export type EndpointRole = 'holder' | 'member' | 'phase';

export interface RunEndpoint {
	readonly gen?: string | undefined;
	readonly name: string;
	readonly pid: number;
	readonly role: EndpointRole;
	readonly token: string;
}

export interface HeldRun {
	readonly key: string;
	/** Closes `T`, then `L`, then the member endpoint when this acquisition opened it. */
	release(): Promise<void>;
	readonly token: string;
}

export type RunAcquisition =
	| { readonly kind: 'held'; readonly run: HeldRun }
	| { readonly kind: 'refused'; readonly reason: string };

export interface AcquireRunOptions {
	/** Pause points for the interleaving tests. */
	readonly hooks?: { readonly afterLockWon?: () => Promise<void> };
	readonly list?: () => Promise<EndpointListing>;
	/** An endpoint this process already holds for `token`; a takeover passes its own. */
	readonly member?: Endpoint | undefined;
	readonly pid?: number;
	readonly platform?: EndpointPlatform;
	/** Resume run `token` (a takeover) instead of starting a new run. */
	readonly token?: string | undefined;
}

const ROLE_LETTERS: Readonly<Record<string, EndpointRole>> = {
	m: 'member',
	p: 'phase',
	t: 'holder',
};

export function newRunToken(): string {
	return randomBytes(8).toString('hex');
}

export function lockName(key: string): string {
	return `aidd-test-run-${key}`;
}

export function holderName(key: string, token: string, pid: number): string {
	return `${lockName(key)}-t-${token}-${pid}`;
}

export function memberName(key: string, token: string, pid: number): string {
	return `${lockName(key)}-m-${token}-${pid}`;
}

export function phaseName(key: string, token: string, gen: string, pid: number): string {
	return `${lockName(key)}-p-${token}-${gen}-${pid}`;
}

/** The holder, member and phase endpoints of checkout `key` among `names`. */
export function runEndpointsOf(names: ReadonlySet<string>, key: string): RunEndpoint[] {
	const prefix = `${lockName(key)}-`;
	const found: RunEndpoint[] = [];
	for (const name of names) {
		if (!name.startsWith(prefix)) continue;
		const parsed = parseRunEndpoint(name.slice(prefix.length), name);
		if (parsed !== undefined) found.push(parsed);
	}
	return found;
}

function parseRunEndpoint(rest: string, name: string): RunEndpoint | undefined {
	const parts = rest.split('-');
	const role = ROLE_LETTERS[parts[0] ?? ''];
	if (role === undefined) return undefined;
	const expected = role === 'phase' ? 4 : 3;
	if (parts.length !== expected) return undefined;
	const pid = Number(parts[expected - 1]);
	if (!Number.isInteger(pid)) return undefined;
	const token = parts[1]!;
	return role === 'phase'
		? { gen: parts[2], name, pid, role, token }
		: { name, pid, role, token };
}

/** Takes checkout `key`'s run lock in the order the module header describes, or says why not. */
export async function acquireRunLock(
	key: string,
	options: AcquireRunOptions = {},
): Promise<RunAcquisition> {
	const platform = options.platform ?? currentEndpointPlatform();
	const pid = options.pid ?? process.pid;
	const token = options.token ?? newRunToken();
	const list = options.list ?? (() => listEndpoints(platform));
	const lock = await listenEndpoint(lockName(key), platform);
	if (lock === 'in-use') {
		return { kind: 'refused', reason: await lockInUseReason(key, platform, list) };
	}
	let ownMember: Endpoint | undefined;
	try {
		if (options.member === undefined) {
			ownMember = await listenUnique(memberName(key, token, pid), platform);
		}
		await options.hooks?.afterLockWon?.();
		const foreign = await foreignRunReason(key, token, list);
		if (foreign !== undefined) {
			await giveBack(lock, ownMember);
			return { kind: 'refused', reason: foreign };
		}
		const holder = await listenUnique(holderName(key, token, pid), platform);
		const release = async (): Promise<void> => {
			await holder.close();
			await giveBack(lock, ownMember);
		};
		return { kind: 'held', run: { key, release, token } };
	} catch (err) {
		// A failed bind or hook gives back what this attempt opened; a borrowed member stays open.
		await giveBack(lock, ownMember);
		throw err;
	}
}

/** Closes `L`, then the member endpoint when this acquisition opened it. */
async function giveBack(lock: Endpoint, ownMember: Endpoint | undefined): Promise<void> {
	await lock.close();
	await ownMember?.close();
}

/** A listing that throws counts as held, like one that cannot be read. */
export async function listOrHeld(list: () => Promise<EndpointListing>): Promise<EndpointListing> {
	try {
		return await list();
	} catch (err) {
		return { kind: 'held', reason: `endpoint listing failed: ${String(err)}` };
	}
}

/** Why a listing forbids run `token` from going ahead, or undefined when nothing does. */
async function foreignRunReason(
	key: string,
	token: string,
	list: () => Promise<EndpointListing>,
): Promise<string | undefined> {
	const listing = await listOrHeld(list);
	if (listing.kind === 'held')
		return `the test-run endpoints could not be read (${listing.reason})`;
	const other = runEndpointsOf(listing.names, key).find((endpoint) => endpoint.token !== token);
	if (other === undefined) return undefined;
	return `a process of another test run of this checkout is still alive (pid ${other.pid}, ${other.name})`;
}

/** Why the lock name is taken; on macOS a lock file nobody answers on fails closed. */
export async function lockInUseReason(
	key: string,
	platform: EndpointPlatform,
	list: () => Promise<EndpointListing>,
	answers: (name: string) => Promise<boolean> = (name) => endpointAnswers(name, platform),
): Promise<string> {
	if (platform === 'mac' && !(await answers(lockName(key)))) {
		return (
			`a crashed run left the lock file ${macEndpointDir()}/${lockName(key)}; no process holds ` +
			'it. Delete that file to recover (macOS cannot free it automatically).'
		);
	}
	const listing = await list();
	const holder =
		listing.kind === 'listed'
			? runEndpointsOf(listing.names, key).find((endpoint) => endpoint.role === 'holder')
			: undefined;
	return `Another bun test for this repository is already running (pid ${holder?.pid ?? 'unknown'})`;
}

/** Listens on a token-unique name, which no other process can hold. */
export async function listenUnique(name: string, platform: EndpointPlatform): Promise<Endpoint> {
	const endpoint = await listenEndpoint(name, platform);
	if (endpoint === 'in-use')
		throw new Error(`the test-run endpoint ${name} is unexpectedly in use`);
	return endpoint;
}
