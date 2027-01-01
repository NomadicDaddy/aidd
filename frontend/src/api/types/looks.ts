import type { LandRefusal } from 'aidd-shared/runs/land-report';
import type { LookList } from 'aidd-shared/runs/look-list';
import type { AiCoAuthor, OpenRefusal, RecordChange } from 'aidd-shared/runs/look-types';
import type { SentPoint, SentRound } from 'aidd-shared/runs/sent-points';

/** What became of "Land it". */
export interface SessionLanding {
	/** aidd's own words for a refusal, or for why the task is still open. */
	detail: string;
	landed: boolean;
	refusal: 'failed' | 'question' | 'unsaved' | LandRefusal | null;
	taskOpen: boolean;
}

/** What a person wrote at the points of one version. */
export interface SendBackRequest {
	/** The version the page shows; null for an answer when nothing had been built. */
	head: null | string;
	points: Omit<SentPoint, 'id'>[];
	/** What they found good, so that no later round asks it again. */
	settled: string[];
}

/** The points a session works on, or worked on. */
export type SessionRound = Pick<SentRound, 'points' | 'settled' | 'title'>;

/** The question of a session that asked before it had built anything. */
export interface SessionAsked {
	/** The session that went on with the answer. */
	answeredBy: null | string;
	question: PipelineSessionLook['question'];
	/** The titles of the tasks that wait for the answer. */
	tasks: string[];
}

/** What became of "Send back": the session that works on the points, or why none started. */
export type SessionSending =
	| { detail: ''; refusal: null; sessionId: string }
	| { detail: string; refusal: 'question' | OpenRefusal; sessionId: null };

/** What a person looks at in a session's held work, and after it has landed. */
export interface PipelineSessionLook {
	/** Null when git could not read the commits. */
	aiCoAuthors: AiCoAuthor[] | null;
	/** The project has moved on: its version isn't part of this one anymore. */
	behind: boolean;
	branch: string;
	/** Another run works in the project. */
	busy: boolean;
	/** Null once the work has landed. */
	command: null | string;
	/** The newest session that worked on this after points were sent back; null when it is this one. */
	continuedBy: null | string;
	/** Where it would land; null when no branch is checked out there, or once it has landed. */
	destination: { ref: string; tip: string } | null;
	dir: string;
	head: string;
	landedAt: null | string;
	/** Null when the last step left none that can be shown. */
	list: LookList | null;
	madeAt: null | string;
	/** Why there is no list. */
	problems: string[];
	/** What a run asked, while it waits for the answer; with no choices, the person writes one. */
	question: { choices: string[]; question: string } | null;
	recordChanges: RecordChange[];
	/** The tasks of the work; landing closes those it completed. */
	records: { closes: boolean; description: string; id: string; title: string }[];
	/** The work has landed, and its task is still open. */
	taskOpen: boolean;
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
