import { createHash } from 'node:crypto';

/**
 * Why a finding can or cannot be folded. The same reasons, in the same order, as the
 * consolidate-features helper `check-fold-eligibility.ts`, which is staged into projects as a
 * standalone copy and so cannot import this module; one shared fixture set holds the two equal.
 */
export type FoldReason =
	'eligible' | 'invalid-id' | 'not-completed' | 'not-passing' | 'source-changed';

export interface FoldEligibility {
	eligible: boolean;
	reason: FoldReason;
	sha256: string;
}

function parseSource(bytes: Uint8Array): Record<string, unknown> {
	let value: unknown;
	try {
		value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
	} catch {
		throw new Error('Fold source must be valid UTF-8 JSON');
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new Error('Fold source must be a feature JSON object');
	}
	return value as Record<string, unknown>;
}

function reasonFor(record: Record<string, unknown>, changed: boolean): FoldReason {
	if (changed) return 'source-changed';
	if (typeof record.id !== 'string' || record.id.trim() === '') return 'invalid-id';
	if (record.status !== 'completed') return 'not-completed';
	return record.passes === true ? 'eligible' : 'not-passing';
}

/**
 * Whether a finding's bytes can be folded: it is completed and passing now, and, when the caller
 * snapshotted it earlier, it has not changed since (a reopen in between shows as a changed hash).
 * @param bytes The finding's feature.json bytes.
 * @param expectedSha256 The hash taken when the caller read it, if any.
 */
export function assessFoldSource(bytes: Uint8Array, expectedSha256?: string): FoldEligibility {
	if (expectedSha256 !== undefined && !/^[a-f\d]{64}$/iu.test(expectedSha256)) {
		throw new Error('Expected SHA256 must contain exactly 64 hexadecimal characters');
	}
	const record = parseSource(bytes);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	const changed = expectedSha256 !== undefined && sha256 !== expectedSha256.toLowerCase();
	const reason = reasonFor(record, changed);
	return { eligible: reason === 'eligible', reason, sha256 };
}
