// The held write-back rule (Alice #102050): a held run's feature-record changes reach the canonical
// store as a merged run's do, except that a record the run moved to `completed` is written back as
// `waiting_approval`, parked `held-for-review` with the branch pin. Its code hasn't reached main,
// so nothing may read it as landed, and agents skip `waiting_approval` so nobody re-picks it. A
// person completes it after `aidd land`, through `aidd records change`.

import { type Feature, HELD_FOR_REVIEW_PARK_KIND } from 'aidd-shared/metadata/features';
import { serializeFeatureFile } from 'aidd-shared/metadata/store/serialize';

import type { HeldPin } from './worktree-evidence.ts';
import type { MetadataWriteBackTransform } from './worktree-metadata-session.ts';

const featureFilePattern = /^features\/[^/]+\/feature\.json$/;

function parseRecord(content: Uint8Array | undefined): Feature | undefined {
	if (content === undefined) return undefined;
	try {
		const parsed: unknown = JSON.parse(new TextDecoder().decode(content));
		return typeof parsed === 'object' && parsed !== null ? (parsed as Feature) : undefined;
	} catch {
		return undefined;
	}
}

/** The record a held run completed, parked for review: never completed, passing or shipped. */
export function heldRecord(record: Feature, pin: HeldPin, parkedAt: string): Feature {
	const { completedAt: _completedAt, shippedVersion: _shippedVersion, ...rest } = record;
	return {
		...rest,
		blockingContext: {
			held: { branch: pin.branch, head: pin.head, runId: pin.runId, worktree: pin.dir },
			kind: HELD_FOR_REVIEW_PARK_KIND,
			parkedAt,
			reason: `held for review on ${pin.branch} at ${pin.head}; land it with aidd land, then complete it with aidd records change`,
		},
		passes: false,
		status: 'waiting_approval',
	};
}

/** The write-back transform for a held run: only feature records the run moved to `completed`
 * change; every other file, and every other record, is written as the run left it. */
export function heldRecordTransform(pin: HeldPin, parkedAt: string): MetadataWriteBackTransform {
	return (rel, content, canonical) => {
		if (!featureFilePattern.test(rel)) return content;
		const record = parseRecord(content);
		if (record?.status !== 'completed') return content;
		if (parseRecord(canonical)?.status === 'completed') return content;
		const text = new TextDecoder().decode(content);
		return new TextEncoder().encode(
			serializeFeatureFile(heldRecord(record, pin, parkedAt), text),
		);
	};
}
