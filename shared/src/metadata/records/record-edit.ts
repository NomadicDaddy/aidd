import { type Feature, featureSchema } from '../features.ts';
import { layoutPrinter } from './render.ts';
import { type ProjectSnapshot, recordPath, requireRecord } from './snapshot.ts';
import { type FileChange, type RawRecord, RecordRefusal } from './types.ts';

function isObject(value: unknown): value is RawRecord {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Apply a JSON merge patch (RFC 7396): an object merges key by key, `null` removes a key, and any
 * other value replaces what was there. Keys keep their place; new keys are added at the end.
 */
export function applyMergePatch(target: RawRecord, patch: RawRecord): RawRecord {
	const result: RawRecord = { ...target };
	for (const [key, value] of Object.entries(patch)) {
		if (value === null) delete result[key];
		else if (isObject(value) && isObject(result[key])) {
			result[key] = applyMergePatch(result[key], value);
		} else result[key] = value;
	}
	return result;
}

/** A copy of the record with `text` added as its last note; a lone string note becomes a list. */
export function withNote(record: RawRecord, text: string): RawRecord {
	const notes = record.notes;
	const list = Array.isArray(notes) ? [...notes] : typeof notes === 'string' ? [notes] : [];
	return { ...record, notes: [...list, text] };
}

/** The record read through the feature schema, as the store and check-features read it. */
export function asFeature(record: RawRecord, directory: string): Feature {
	const result = featureSchema.safeParse(record);
	if (!result.success) {
		const issue = result.error.issues[0];
		const where = issue?.path.join('.') ?? '';
		const detail =
			issue === undefined ? '' : ` (${where === '' ? 'record' : where}: ${issue.message})`;
		throw new RecordRefusal(
			`${recordPath(directory)} would not match the feature schema${detail}`,
		);
	}
	return { ...result.data, directory };
}

/** The change that writes `next` over an existing record, keeping its layout. */
export function recordChange(
	snapshot: ProjectSnapshot,
	directory: string,
	next: RawRecord,
): FileChange {
	const current = requireRecord(snapshot, directory);
	const path = recordPath(directory);
	const before = current.raw.toString('utf8');
	return { after: layoutPrinter(path, before)(next), before: current.raw, path };
}

/** Refuse when a planned record write changes nothing. */
export function requireDifferent(change: FileChange): void {
	if (change.before !== null && change.after === change.before.toString('utf8')) {
		throw new RecordRefusal(`${change.path} would not change`);
	}
}

/** Today's date, YYYY-MM-DD, in UTC: the form record notes are dated with. */
export function noteDate(now: Date): string {
	return now.toISOString().slice(0, 10);
}
