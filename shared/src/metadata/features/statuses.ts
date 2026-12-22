import {
	acceptanceContextSchema,
	acceptanceSchema,
	type Feature,
	FEATURE_PARK_KINDS,
	type FeatureParkKind,
	type FeatureValidationIssue,
	HELD_FOR_REVIEW_PARK_KIND,
} from './types.ts';

// The full canonical status vocabulary. 'completed' is the only completion status: strays like
// 'done' or 'verified' are invalid data, never aliases. Three statuses park a record so no run
// selects it, each for its own reason (blocked-status-for-condition-parked-records,
// awaiting-acceptance-status):
// - 'waiting_approval': a person decides, and only for planned work beyond the MVP milestone born
//   parked, or the agent's STOP-AND-PARK question.
// - 'blocked': a run parked it on a named condition, and its blockingContext says what clears it.
// - 'awaiting_acceptance': the work is done, reviewed and on main, and waits only on a named
//   person's acceptance, after which it moves to 'completed' carrying that acceptance.
// 'deferred' is recorded scope the owner has set aside: kept, never selected, not waiting on
// anyone, and set or cleared only by a person (see isFeatureDeferred).
export const FEATURE_STATUSES = [
	'backlog',
	'in_progress',
	'completed',
	'waiting_approval',
	'blocked',
	'awaiting_acceptance',
	'deferred',
] as const;

export type FeatureStatus = (typeof FEATURE_STATUSES)[number];

export function isValidFeatureStatus(status: string): status is FeatureStatus {
	return (FEATURE_STATUSES as readonly string[]).includes(status);
}

/**
 * The one status the panel may set inline on a record waiting for approval: a person sets it aside.
 * The backend's inline status check and the Dashboard's waiting row both read it, so the button
 * can't ask for a change the route refuses.
 */
export const WAITING_APPROVAL_INLINE_STATUS = 'deferred' satisfies FeatureStatus;

/** Statuses no run, planner or launch-eligibility check may select. */
export const PARKED_FEATURE_STATUSES: ReadonlySet<string> = new Set([
	'awaiting_acceptance',
	'blocked',
	'waiting_approval',
]);

/** Statuses counted as open work: not finished, not set aside. */
export const OPEN_FEATURE_STATUSES: ReadonlySet<string> = new Set([
	'backlog',
	'in_progress',
	...PARKED_FEATURE_STATUSES,
]);

interface ParkableFeature {
	acceptance?: unknown;
	acceptanceContext?: unknown;
	status?: string | undefined;
}

/**
 * Whether a run must leave the record alone: a parked status, or acceptance still owed. A record
 * sent back from `awaiting_acceptance` for rework keeps its acceptanceContext, and only
 * `aidd records close --accepted-by --evidence` completes it, so no run selects it.
 */
export function isFeatureParked(feature: ParkableFeature): boolean {
	if (feature.status !== undefined && PARKED_FEATURE_STATUSES.has(feature.status)) return true;
	return isAcceptanceOwed(feature);
}

/**
 * A run's completion of a record that still owes its acceptance, as the run writes it back: no run
 * selects such a record, but an agent can still mark it completed on disk, and it then waits for the
 * acceptance again rather than failing the run's write. Undefined when the record owes none.
 */
export function awaitingAcceptanceInstead(feature: Feature): Feature | undefined {
	if (feature.acceptanceContext === undefined || feature.acceptance !== undefined)
		return undefined;
	const { completedAt: _completedAt, ...rest } = feature;
	return { ...rest, passes: false, status: 'awaiting_acceptance' };
}

function isAcceptanceOwed(feature: ParkableFeature): boolean {
	return (
		feature.acceptanceContext !== undefined &&
		feature.acceptance === undefined &&
		feature.status !== 'completed'
	);
}

/**
 * Why a write would drop the acceptance a record waits for, or undefined. Once a record carries an
 * acceptanceContext it keeps it, in every later change: dropping it, in one write or across two,
 * would let the record complete without the acceptance it owes.
 */
export function acceptanceDropIssue(
	previous: { acceptanceContext?: unknown } | undefined,
	next: { acceptanceContext?: unknown },
): string | undefined {
	if (previous?.acceptanceContext === undefined || next.acceptanceContext !== undefined) {
		return undefined;
	}
	return 'its acceptanceContext stays with the record; acceptance owed is given with aidd records close --accepted-by and --evidence';
}

/** Throws when a store write would drop the acceptance the record on disk waits for. */
export function assertAcceptanceKept(
	previous: Feature | undefined,
	next: Feature,
	id: string,
): void {
	const dropped = acceptanceDropIssue(previous, next);
	if (dropped !== undefined) throw new Error(`Cannot write '${id}': ${dropped}`);
}

const PARK_WAITS_ON: Readonly<Record<FeatureParkKind, string>> = {
	'blocked-verification':
		'Someone runs the live verification the agent could not, then completes the record or returns it to backlog.',
	'failed-gate':
		'A coding run that ends with the gate green and this work committed; the record then returns to backlog by itself.',
	flailing:
		'A person looks at the stopped run and decides: return the record to backlog, revise it, or drop it.',
	'verification-recovery':
		'The timed-out verification passing: a person reruns it, then completes the record or returns it to backlog.',
};

/** The waitsOn sentence a run writes when it parks a record as `blocked`, naming what clears it. */
export function parkWaitsOn(kind: FeatureParkKind): string {
	return PARK_WAITS_ON[kind];
}

/** The waitsOn sentence for a record held for review on a pinned branch. */
export function heldWaitsOn(branch: string): string {
	return `\`aidd land\` of branch ${branch} after its review, then \`aidd records change\` to complete the record.`;
}

const BLOCKED_KINDS: ReadonlySet<string> = new Set([
	...FEATURE_PARK_KINDS,
	HELD_FOR_REVIEW_PARK_KIND,
]);

function blockedIssues(feature: Feature, id: string): FeatureValidationIssue[] {
	const context = feature.blockingContext;
	const kind = context?.kind;
	if (kind === undefined || !BLOCKED_KINDS.has(kind)) {
		return [
			{
				id,
				message: `A blocked record needs a blockingContext whose kind is one of: ${[...BLOCKED_KINDS].join(', ')}`,
			},
		];
	}
	if (typeof context?.waitsOn !== 'string' || context.waitsOn.trim() === '') {
		return [
			{
				id,
				message: `A blocked record's blockingContext needs a waitsOn sentence naming who or what clears it (kind '${kind}')`,
			},
		];
	}
	return [];
}

/**
 * The rules each parked or accepted status places on the record's own contexts: `blocked` names
 * its kind and what it waits on, `awaiting_acceptance` carries an acceptanceContext, and a
 * completed record that waited for acceptance carries the acceptance it was given, so no path to
 * `completed` can skip it. `waiting_approval` has no rule here: records parked under it before
 * `blocked` existed stay valid until their project's one-time move.
 */
export function statusContextIssues(feature: Feature, id: string): FeatureValidationIssue[] {
	if (feature.status === 'blocked') return blockedIssues(feature, id);
	if (
		feature.status === 'awaiting_acceptance' &&
		!acceptanceContextSchema.safeParse(feature.acceptanceContext).success
	) {
		return [
			{
				id,
				message:
					'An awaiting_acceptance record needs an acceptanceContext naming its acceptor, the acceptance owed, its commits and the gate that covers them',
			},
		];
	}
	if (
		feature.status === 'completed' &&
		feature.acceptanceContext !== undefined &&
		!acceptanceSchema.safeParse(feature.acceptance).success
	) {
		return [
			{
				id,
				message:
					'A completed record that waited for acceptance needs the acceptance it was given: by, at and evidence',
			},
		];
	}
	return [];
}

/** Refuse to persist a record whose status lacks the context that status requires. */
export function assertStatusContext(feature: Feature, id: string): void {
	const issues = statusContextIssues(feature, id);
	if (issues.length > 0) {
		throw new Error(`Cannot write '${id}': ${issues.map((issue) => issue.message).join('; ')}`);
	}
}
