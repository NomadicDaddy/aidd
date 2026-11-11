import type { Feature, FeatureValidationIssue } from './types.ts';

// Fields a record must not carry any more. The schema is passthrough, so without this list a
// retired field would still validate as ordinary context and come back through hand edits or
// agent writes.
//
// assignedTo: every record belongs to its app's lead, and a per-record owner name misled the team
// about who was responsible (Phillip #42024, 2026-11-11).
const RETIRED_FIELDS: Readonly<Record<string, string>> = {
	assignedTo: "every record belongs to its app's lead, so a record has no owner of its own",
};

export function retiredFieldIssues(feature: Feature, id: string): FeatureValidationIssue[] {
	return Object.entries(RETIRED_FIELDS)
		.filter(([field]) => Object.hasOwn(feature, field))
		.map(([field, reason]) => ({
			id,
			message: `Retired field '${field}': ${reason}. Remove it from the record.`,
		}));
}
