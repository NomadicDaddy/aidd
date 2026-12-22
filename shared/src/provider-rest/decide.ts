import type { BackendName } from '../plan/types.ts';

/**
 * Provider rest: a resting backend is not started for new runs until its rest ends. Runs already
 * going are never switched mid-run; rest is decided once, when a launch picks its backend.
 *
 * Who chose the backend decides what a rest does to the launch. A person who picked it for this
 * launch is refused, because quietly overriding a deliberate choice is the failure rest must not
 * cause. A default or standing configuration (a schedule's or recipe step's launch target, the
 * Director's automatic cycle) moves to a substitute only when the owner has allowed one for the
 * resting backend in config (`providerRestSubstitutes`). Otherwise it is refused too, with the
 * rest's reason and end: switching provider around a failure is the owner's decision, never
 * aidd's (Steward #110100, after codex took native's runs unasked on 2026-12-20).
 */

export type ProviderRestSource = 'manual' | 'rate_limit';

export interface ProviderRest {
	backend: BackendName;
	reason: string;
	/** ISO timestamp the rest was written. */
	setAt: string;
	source: ProviderRestSource;
	/** ISO timestamp the rest ends; a rest at or before now is over. */
	until: string;
}

/**
 * The backends a rate limit may rest on its own: the subscription CLIs, whose plan limits report a
 * reset time. The pay-per-token and local backends (native, openai, ollama, lmstudio) rest only
 * when a person rests them.
 */
export const AUTO_REST_BACKENDS: readonly BackendName[] = ['claude-code', 'codex', 'grok'];

/**
 * The substitutes the owner allows, keyed by the backend that rests: each value lists, in order,
 * where a default or standing launch of that backend may go while it rests. A backend with no
 * entry has none, and there is no built-in list.
 */
export type ProviderRestSubstitutes = Partial<Record<BackendName, readonly BackendName[]>>;

export interface RestDecisionInput {
	/** Skip rest entirely: the person chose "run anyway", or a launcher already decided. */
	ignoreRest: boolean;
	now: Date;
	/** True only when a person picked `requested` for this very launch. */
	personPicked: boolean;
	requested: BackendName;
	rests: readonly ProviderRest[];
	substitutes: ProviderRestSubstitutes;
}

export interface RestSubstitution {
	from: BackendName;
	note: string;
	rest: ProviderRest;
}

export type RestDecision =
	| {
			/** Where a person can go instead: the first substitute not resting, if any. */
			alternative: BackendName | undefined;
			kind: 'refuse';
			message: string;
			/** The requested backend's own rest, whatever else is resting. */
			rest: ProviderRest;
			/** When every allowed substitute rests too: the first of all those rests to end (ISO). */
			retryAt?: string;
	  }
	| { backend: BackendName; kind: 'run'; substitution?: RestSubstitution };

export function activeRests(rests: readonly ProviderRest[], now: Date): ProviderRest[] {
	const out: ProviderRest[] = [];
	for (const rest of rests) {
		if (Date.parse(rest.until) > now.getTime()) out.push(rest);
	}
	return out;
}

function pad(value: number): string {
	return value < 10 ? `0${value}` : String(value);
}

// Templates below interpolate plain variables only, never calls: Bun 1.4 on Windows has crashed
// on expressions nested in template substitutions.

/** Local wall-clock end time; the date is added only when the rest does not end today. */
export function formatRestUntil(until: string, now: Date): string {
	const end = new Date(until);
	const hours = pad(end.getHours());
	const minutes = pad(end.getMinutes());
	const time = `${hours}:${minutes}`;
	if (end.toDateString() === now.toDateString()) return time;
	const year = String(end.getFullYear());
	const month = pad(end.getMonth() + 1);
	const day = pad(end.getDate());
	return `${year}-${month}-${day} ${time}`;
}

function describe(rest: ProviderRest, now: Date): string {
	const reason = rest.reason.trim();
	const suffix = reason.length > 0 ? ` (${reason})` : '';
	const until = formatRestUntil(rest.until, now);
	return `resting until ${until}${suffix}`;
}

function firstAvailable(
	substitutes: readonly BackendName[],
	skip: BackendName,
	resting: ReadonlyMap<BackendName, ProviderRest>,
): BackendName | undefined {
	for (const candidate of substitutes) {
		if (candidate !== skip && !resting.has(candidate)) return candidate;
	}
	return undefined;
}

/** Of the requested backend's rest and its allowed substitutes' rests, the one that ends first. */
function firstToEnd(
	allowed: readonly BackendName[],
	rest: ProviderRest,
	resting: ReadonlyMap<BackendName, ProviderRest>,
): ProviderRest {
	let earliest = rest;
	for (const candidate of allowed) {
		const other = resting.get(candidate);
		if (other !== undefined && Date.parse(other.until) < Date.parse(earliest.until)) {
			earliest = other;
		}
	}
	return earliest;
}

/**
 * A default or standing launch that cannot move. Its `rest` stays the requested backend's own, so
 * every surface prints that reason and end; with substitutes allowed but all resting, `retryAt`
 * carries the first of their ends separately, as the earliest time a launch could run.
 */
function refuseUnmoved(
	allowed: readonly BackendName[],
	rest: ProviderRest,
	resting: ReadonlyMap<BackendName, ProviderRest>,
	now: Date,
): RestDecision {
	const requested = rest.backend;
	const restText = describe(rest, now);
	if (allowed.length === 0) {
		const none = `no substitute is allowed for ${requested} in config (providerRestSubstitutes)`;
		return {
			alternative: undefined,
			kind: 'refuse',
			message: `${requested} is ${restText}; ${none}`,
			rest,
		};
	}
	const earliest = firstToEnd(allowed, rest, resting);
	const ends = formatRestUntil(earliest.until, now);
	const first = earliest.backend;
	const allResting = 'every substitute allowed for it is resting too, and the first rest ends';
	return {
		alternative: undefined,
		kind: 'refuse',
		message: `${requested} is ${restText}; ${allResting} at ${ends} (${first})`,
		rest,
		retryAt: earliest.until,
	};
}

export function decideRestedBackend(input: RestDecisionInput): RestDecision {
	const run = { backend: input.requested, kind: 'run' } as const;
	if (input.ignoreRest) return run;
	const resting = new Map<BackendName, ProviderRest>();
	for (const rest of activeRests(input.rests, input.now)) resting.set(rest.backend, rest);
	const rest = resting.get(input.requested);
	if (rest === undefined) return run;

	const requested = input.requested;
	const allowed = (input.substitutes[requested] ?? []).filter((backend) => backend !== requested);
	const alternative = firstAvailable(allowed, requested, resting);
	const restText = describe(rest, input.now);
	if (input.personPicked) {
		return { alternative, kind: 'refuse', message: `${requested} is ${restText}`, rest };
	}
	if (alternative === undefined) return refuseUnmoved(allowed, rest, resting, input.now);
	return {
		backend: alternative,
		kind: 'run',
		substitution: {
			from: requested,
			note: `${alternative}, substituted for ${requested}: ${restText}`,
			rest,
		},
	};
}
