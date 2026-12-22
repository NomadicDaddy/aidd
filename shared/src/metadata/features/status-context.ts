import {
	acceptanceContextSchema,
	acceptanceSchema,
	type Feature,
	FEATURE_PARK_KINDS,
	type FeatureValidationIssue,
	HELD_FOR_REVIEW_PARK_KIND,
} from './types.ts';

// What each status requires of the record that carries it. These checks run the record schemas, so
// they load zod; statuses.ts doesn't, because the browser imports it.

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
