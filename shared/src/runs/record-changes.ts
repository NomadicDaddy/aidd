// What held work changed in the project's records, field by field, worked out from their own texts.

import type { RecordTexts } from './held-record-texts.ts';
import type { FieldChange, RecordChange } from './look-types.ts';

type Fields = Record<string, unknown>;

/** The roadmap's own path, which stands for it where a record's id would. */
const ROADMAP = 'roadmap.json';

/** What a write stamps by itself. */
const STAMPS = ['updatedAt'];
/** What completing a record sets. On a record the held work completed, that is no news. */
const COMPLETION = [
	...STAMPS,
	'affectedFiles',
	'blockingContext',
	'completedAt',
	'notes',
	'passes',
	'shippedVersion',
	'status',
	'summary',
];

// A text that isn't JSON is compared as a whole.
function parsed(text: null | string | undefined): Fields | undefined {
	if (text === null || text === undefined) return undefined;
	const whole = { 'whole file': text };
	try {
		const value: unknown = JSON.parse(text);
		return typeof value === 'object' && value !== null ? (value as Fields) : whole;
	} catch {
		return whole;
	}
}

function shown(value: unknown): string {
	if (value === undefined) return '';
	return typeof value === 'string' ? value : JSON.stringify(value, null, '\t');
}

function fieldChanges(before: Fields, after: Fields, ignored: readonly string[]): FieldChange[] {
	const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
	return names
		.filter((name) => !ignored.includes(name))
		.map((field) => ({
			after: shown(after[field]),
			before: shown(before[field]),
			field,
		}))
		.filter((change) => change.after !== change.before);
}

function recordId(path: string): string | undefined {
	return /^features\/([^/]+)\//.exec(path)?.[1];
}

function kindOf(before: Fields | undefined, after: Fields | undefined): RecordChange['kind'] {
	if (before === undefined) return 'new';
	return after === undefined ? 'removed' : 'changed';
}

/** What the roadmap says of each record, such as its milestone. */
function entries(roadmap: Fields): Fields {
	return (roadmap['features'] ?? {}) as Fields;
}

/** The fields of each record's roadmap entry that changed, came or went. */
function entryChanges(before: Fields, after: Fields): Map<string, FieldChange[]> {
	const [was, is] = [entries(before), entries(after)];
	const changes = new Map<string, FieldChange[]>();
	for (const id of new Set([...Object.keys(was), ...Object.keys(is)])) {
		const fields = fieldChanges((was[id] ?? {}) as Fields, (is[id] ?? {}) as Fields, []);
		if (fields.length > 0) changes.set(id, fields);
	}
	return changes;
}

function titleOf(record: Fields | undefined): string | undefined {
	const title = record?.['title'];
	return typeof title === 'string' && title !== '' ? title : undefined;
}

// A new record and a removed one have nothing to compare.
function ownChanges(
	before: Fields | undefined,
	after: Fields | undefined,
	completed: boolean,
): FieldChange[] {
	if (before === undefined || after === undefined) return [];
	return fieldChanges(before, after, completed ? COMPLETION : STAMPS);
}

function recordOf(
	texts: RecordTexts,
	id: string,
): { after: Fields | undefined; before: Fields | undefined } {
	const text = texts[`features/${id}/feature.json`];
	return { after: parsed(text?.after), before: parsed(text?.before) };
}

/** What is known of the records beside their kept texts. */
interface KnownRecords {
	/** The records the held work completed; what completing them set is left out. */
	held: ReadonlySet<string>;
	titles: ReadonlyMap<string, string>;
}

function changeOf(texts: RecordTexts, id: string, { held, titles }: KnownRecords): RecordChange {
	const title = titles.get(id) ?? id;
	const { after, before } = recordOf(texts, id);
	// Untouched, or added and removed again: only its place in the roadmap can have changed.
	if (before === undefined && after === undefined)
		return { fields: [], kind: 'changed', record: id, title };
	return {
		fields: ownChanges(before, after, held.has(id)),
		kind: kindOf(before, after),
		record: id,
		title: titleOf(after ?? before) ?? title,
	};
}

/**
 * The records a held run changed, added or removed, by id, and last what it changed in the roadmap
 * itself.
 * @param texts The texts kept for the run.
 * @param known The records it completed, and the titles of all.
 */
export function recordChanges(texts: RecordTexts, known: KnownRecords): RecordChange[] {
	const roadmap = texts[ROADMAP];
	const [before, after] = [parsed(roadmap?.before) ?? {}, parsed(roadmap?.after) ?? {}];
	const moved = entryChanges(before, after);
	const filed = Object.keys(texts).flatMap((path) => recordId(path) ?? []);
	const changes = [...new Set([...filed, ...moved.keys()])].sort().map((id): RecordChange => {
		const change = changeOf(texts, id, known);
		// A new or removed record comes and goes with its place in the roadmap.
		if (change.kind !== 'changed') return change;
		// aidd writes some fields, such as the dependencies, in both places.
		const own = new Set(change.fields.map(({ field }) => field));
		const place = (moved.get(id) ?? []).filter(({ field }) => !own.has(field));
		return { ...change, fields: [...change.fields, ...place] };
	});
	const plan = fieldChanges(before, after, ['features']);
	return [
		...changes,
		{ fields: plan, kind: 'changed' as const, record: ROADMAP, title: 'Roadmap' },
	].filter(({ fields, kind }) => kind !== 'changed' || fields.length > 0);
}
