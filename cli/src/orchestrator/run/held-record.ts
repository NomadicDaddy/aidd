// The held write-back rule (Alice #102050): a held run's feature-record changes reach the canonical
// store as a merged run's do, except that a record the run moved to `completed` is written back as
// `blocked`, parked `held-for-review` with the branch pin. Its code hasn't reached main, so nothing
// may read it as landed, and no run selects a `blocked` record, so nobody re-picks it. "Land it"
// on the session's page completes it, and so does `aidd land --complete` after a landing by hand.

import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import {
	type Feature,
	HELD_FOR_REVIEW_PARK_KIND,
	type HeldBlockingContext,
	heldForReview,
	heldWaitsOn,
} from 'aidd-shared/metadata/features';
import { serializeFeatureFile } from 'aidd-shared/metadata/store/serialize';

const featureFilePattern = /^features\/[^/]+\/feature\.json$/;

function parseRecord(content: Buffer | null): Feature | undefined {
	if (content === null) return undefined;
	try {
		const parsed: unknown = JSON.parse(content.toString('utf8'));
		return typeof parsed === 'object' && parsed !== null ? (parsed as Feature) : undefined;
	} catch {
		return undefined;
	}
}

// A session's later steps may still add to its hold, so a record held by one of its steps names no
// land command: the session report gives it once the session ends.
function parkReason(pin: HeldRunPin): string {
	const held = `held for review on ${pin.branch} at ${pin.head}`;
	if (pin.session === undefined)
		return `${held}; land it with aidd land, then complete it with aidd land --complete`;
	return `${held} by pipeline session ${pin.session}; once the session ends, land it on the session's page, which completes it too, or with the command its report gives`;
}

/** The record a held run completed, parked for review: never completed, passing or shipped. */
export function heldRecord(record: Feature, pin: HeldRunPin, parkedAt: string): Feature {
	const { completedAt, shippedVersion, shipsNothing, ...rest } = record;
	return {
		...rest,
		blockingContext: {
			held: {
				branch: pin.branch,
				...(completedAt === undefined ? {} : { completedAt }),
				head: pin.head,
				runId: pin.runId,
				...(shippedVersion === undefined ? {} : { shippedVersion }),
				...(shipsNothing === undefined ? {} : { shipsNothing }),
				worktree: pin.dir,
			},
			kind: HELD_FOR_REVIEW_PARK_KIND,
			parkedAt,
			reason: parkReason(pin),
			waitsOn: heldWaitsOn(pin.branch),
		},
		passes: false,
		status: 'blocked',
	};
}

/** A canonical feature record this hold parked, or undefined for any other file. */
function parkedByHold(
	path: string,
	content: Buffer | null,
	holdRunId: string,
): { context: HeldBlockingContext; record: Feature } | undefined {
	if (!featureFilePattern.test(path)) return undefined;
	const record = parseRecord(content);
	const context = record === undefined ? undefined : heldForReview(record);
	if (record === undefined || context?.held.runId !== holdRunId) return undefined;
	return { context, record };
}

/** Whether a canonical file is a record this hold parked for review. */
export function isParkedByHold(path: string, content: Buffer | null, holdRunId: string): boolean {
	return parkedByHold(path, content, holdRunId) !== undefined;
}

function serialized(record: Feature, previous: Buffer): Buffer {
	return Buffer.from(serializeFeatureFile(record, previous.toString('utf8')));
}

/** How a later step of the hold sees a canonical file: a record this hold parked is completed, as
 * the earlier step left it on the branch. Everything else is seen as it is. */
export function recordAsHeldStepSees(path: string, content: Buffer, holdRunId: string): Buffer {
	const parked = parkedByHold(path, content, holdRunId);
	if (parked === undefined) return content;
	const { completedAt, shippedVersion, shipsNothing } = parked.context.held;
	const { blockingContext: _blockingContext, ...rest } = parked.record;
	const seen: Feature = {
		...rest,
		...(completedAt === undefined ? {} : { completedAt }),
		...(shippedVersion === undefined ? {} : { shippedVersion }),
		...(shipsNothing === undefined ? {} : { shipsNothing }),
		passes: true,
		status: 'completed',
	};
	return serialized(seen, content);
}

/** A record this hold parked earlier, naming the hold's head now; undefined for any other file. */
export function reparkedRecord(
	path: string,
	content: Buffer | null,
	pin: HeldRunPin,
): Buffer | undefined {
	const parked = parkedByHold(path, content, pin.runId);
	if (parked === undefined || content === null) return undefined;
	const { context, record } = parked;
	const held = { ...context.held, head: pin.head };
	const blockingContext = { ...context, held, reason: parkReason(pin) };
	return serialized({ ...record, blockingContext }, content);
}

/** What a held run writes back for one file it left: a feature record it moved to `completed` is
 * parked for review; every other file, and every other record, is written as the run left it.
 * @param file The file's `.aidd` path, the run's content, and the canonical content it replaces
 * (null for a new file).
 */
export function heldRecordContent(
	file: { canonical: Buffer | null; content: Buffer; path: string },
	pin: HeldRunPin,
	parkedAt: string,
): Buffer {
	const { canonical, content, path } = file;
	if (!featureFilePattern.test(path)) return content;
	const record = parseRecord(content);
	if (record?.status !== 'completed') return content;
	if (parseRecord(canonical)?.status === 'completed') return content;
	return serialized(heldRecord(record, pin, parkedAt), content);
}
