import type { AuditApplicabilityCell, AuditAssuranceBucket } from '../../../api/types.ts';
import type { AuditApplicabilityRow } from '../../../api/types/audits.ts';

export interface MatrixBucketGroup {
	buckets: AuditAssuranceBucket[];
}

/** What a grouped column says about itself: its visible range, how many buckets, and which. */
export interface MatrixBucketGroupLabel {
	count: number;
	label: string;
	members: string[];
}

/**
 * Names a column that may stand for several equivalent buckets. A single bucket is its own label;
 * a span reads "First – Last" and carries its count and members, so a reader looking for a bucket
 * inside the range can find it (sweep P2, audits-applicability).
 */
export function bucketGroupLabel(
	group: MatrixBucketGroup,
	labels: Record<AuditAssuranceBucket, string>,
): MatrixBucketGroupLabel {
	const members = group.buckets.map((bucket) => labels[bucket]);
	const first = members[0] ?? '';
	const last = members.at(-1) ?? first;
	return {
		count: members.length,
		label: members.length > 1 ? `${first} – ${last}` : first,
		members,
	};
}

function cellsMatch(left: AuditApplicabilityCell, right: AuditApplicabilityCell): boolean {
	return (
		left.applies === right.applies &&
		left.conditional === right.conditional &&
		left.effect === right.effect &&
		left.ruleId === right.ruleId &&
		left.source === right.source
	);
}

function columnsMatch(
	rows: AuditApplicabilityRow[],
	left: AuditAssuranceBucket,
	right: AuditAssuranceBucket,
): boolean {
	return rows.every((row) => cellsMatch(row.byBucket[left], row.byBucket[right]));
}

/**
 * Groups adjacent assurance buckets only when every audit resolves to the same complete cell.
 * Comparing provenance as well as effect keeps a compact column from hiding a different rule.
 */
export function groupEquivalentBuckets(
	rows: AuditApplicabilityRow[],
	buckets: AuditAssuranceBucket[],
): MatrixBucketGroup[] {
	const groups: MatrixBucketGroup[] = [];
	for (const bucket of buckets) {
		const previous = groups.at(-1);
		const previousBucket = previous?.buckets.at(-1);
		if (previous && previousBucket && columnsMatch(rows, previousBucket, bucket)) {
			previous.buckets.push(bucket);
		} else {
			groups.push({ buckets: [bucket] });
		}
	}
	return groups;
}
