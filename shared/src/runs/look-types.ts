// What aidd itself finds in held work, as the page shows it. Types only, so that the browser's
// build takes nothing of the code that reads git and files.

/** A commit that credits an AI, with the line that does. */
export interface AiCoAuthor {
	ai: string;
	commit: string;
	line: string;
	subject: string;
}

/** One field of a record. A missing side is an empty text; a value that isn't a text is JSON. */
export interface FieldChange {
	after: string;
	before: string;
	field: string;
}

export interface RecordChange {
	fields: FieldChange[];
	kind: 'changed' | 'new' | 'removed';
	record: string;
	title: string;
}

/** Why held work wasn't opened again. Where the page has words for a refused landing, these match. */
export type OpenRefusal =
	| 'busy'
	| 'failed'
	| 'landed'
	| 'session-open'
	| 'unfinished-publication'
	| 'unsaved'
	| 'work-moved';
