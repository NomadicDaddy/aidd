import type { LookList } from 'aidd-shared/runs/look-list';
import type { AiCoAuthor, RecordChange } from 'aidd-shared/runs/look-types';

/** What a person looks at in a session's held work, and after it has landed. */
export interface PipelineSessionLook {
	/** Null when git could not read the commits. */
	aiCoAuthors: AiCoAuthor[] | null;
	branch: string;
	/** Null once the work has landed. */
	command: null | string;
	dir: string;
	head: string;
	landedAt: null | string;
	/** Null when the last step left none that can be shown. */
	list: LookList | null;
	madeAt: null | string;
	/** Why there is no list. */
	problems: string[];
	recordChanges: RecordChange[];
	/** The tasks the work completed. */
	records: { description: string; id: string; title: string }[];
	/** Files the last run left uncommitted in the held copy. */
	unsaved: string[];
}

/** A picture (as a data URL) or a log that a session's list names. */
export interface SessionEvidence {
	content: string;
	kind: 'picture' | 'text';
	/** Only the end of a long log is there. */
	truncated: boolean;
}
