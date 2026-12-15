import type { Feature, FeatureValidationIssue } from './types.ts';

// Allows for ordinary clock skew between processes. A later stamp is an agent typing a time rather
// than reading the clock, and it misorders every age and recency reading that trusts the field.
const FUTURE_TIMESTAMP_SKEW_MS = 10 * 60 * 1000;

const TIMESTAMP_FIELDS = ['completedAt', 'createdAt', 'updatedAt'] as const;

/** A record the template seeded, which a derived app cannot edit: its stamps are only warned about.
 * This is the timestamps-not-in-the-future record's definition (criterion 8), the record alone,
 * since validation is not told whether it is running inside the template repository. */
function templateOwned(feature: Feature): boolean {
	return typeof feature['spernakit_version'] === 'string';
}

function parsedStamp(
	feature: Feature,
	field: (typeof TIMESTAMP_FIELDS)[number],
): number | undefined {
	const value = feature[field];
	if (typeof value !== 'string') return undefined;
	const ms = Date.parse(value);
	return Number.isNaN(ms) ? undefined : ms;
}

/** A stamp that won't parse, or a createdAt after its updatedAt. completedAt before createdAt is not
 * checked: createdAt dates the record and completedAt the work, so a backfilled record can rightly
 * have its work completed first. */
function stampShapeProblems(feature: Feature): string[] {
	const problems: string[] = [];
	for (const field of TIMESTAMP_FIELDS) {
		const value = feature[field];
		if (typeof value === 'string' && parsedStamp(feature, field) === undefined) {
			problems.push(`${field} '${value}' is not a valid timestamp`);
		}
	}
	const createdMs = parsedStamp(feature, 'createdAt');
	const updatedMs = parsedStamp(feature, 'updatedAt');
	if (createdMs !== undefined && updatedMs !== undefined && createdMs > updatedMs) {
		problems.push(
			`createdAt '${String(feature.createdAt)}' is later than updatedAt '${String(feature.updatedAt)}'`,
		);
	}
	return problems;
}

/** The stamp issues a project must fix: any stamp in the future, and on its own records a stamp that
 * won't parse or a createdAt after updatedAt. */
export function timestampIssues(
	feature: Feature,
	id: string,
	validatedAtMs: number,
): FeatureValidationIssue[] {
	const issues: FeatureValidationIssue[] = [];
	for (const field of TIMESTAMP_FIELDS) {
		const ms = parsedStamp(feature, field);
		if (ms !== undefined && ms > validatedAtMs + FUTURE_TIMESTAMP_SKEW_MS) {
			issues.push({ id, message: `${field} '${String(feature[field])}' is in the future` });
		}
	}
	if (!templateOwned(feature)) {
		issues.push(...stampShapeProblems(feature).map((message) => ({ id, message })));
	}
	return issues;
}

/** The same shape problems on template-owned records, as warnings, so a derived app never fails for
 * a stamp only the template can change. */
export function templateTimestampWarnings(features: Feature[]): FeatureValidationIssue[] {
	return features.filter(templateOwned).flatMap((feature) => {
		const id = feature.directory ?? feature.id ?? 'unknown';
		return stampShapeProblems(feature).map((message) => ({
			id,
			message,
			path: `.aidd/features/${id}/feature.json`,
		}));
	});
}
