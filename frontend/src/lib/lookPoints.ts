// The points a person judges in held work, in the order they are shown: what the review found
// wrong, what only a person can say, and a few things that are simply good to see. Everything else
// stays in the folds below them.

import type { LookList } from 'aidd-shared/runs/look-list';
import type { RecordChange } from 'aidd-shared/runs/look-types';

import type { PipelineSessionLook } from '../api/types.ts';

export interface LookPoint {
	/** The tasks whose text the work changed, shown inside the point. */
	changes?: RecordChange[];
	/** It says that something is wrong: "Good" then reads "Fine as it is". */
	fault: boolean;
	/** Stays the same for one version of the work, so an answer finds its point again. */
	id: string;
	/** The line above the title: who says so, or why it is asked. */
	kind: string;
	/** The logs that show it, where pictures can't. */
	logs?: string[];
	pictures: string[];
	text: string;
	title: string;
	/** Something worth seeing that nobody has to decide. */
	toSee?: true;
	/** What the person wrote when they sent it back, or answered; `text` then says what became of it. */
	written?: string;
}

/** How many points stand on the page before "Show the others". */
export const SHOWN_POINTS = 7;
/** How many met criteria are shown for their pictures. */
const SHOWN_TO_SEE = 4;

type Criterion = LookList['criteria'][number];

function criterionPoint(criterion: Criterion): Pick<LookPoint, 'id' | 'pictures' | 'title'> {
	const { number, pictures, record, title } = criterion;
	return { id: `criterion:${record}:${number}:${title}`, pictures, title };
}

function faultPoints({ criteria, findings }: LookList): LookPoint[] {
	const unmet = criteria
		.filter(({ result }) => result === 'not-met')
		.map((criterion) => ({
			...criterionPoint(criterion),
			fault: true,
			kind: 'Not met, says the review',
			text: criterion.reason ?? '',
		}));
	const open = findings
		.filter(({ state }) => state === 'open')
		.map(({ detail, pictures, title }) => ({
			fault: true,
			id: `finding:${title}`,
			kind: 'Still open, says the review',
			pictures,
			text: detail,
			title,
		}));
	return [...unmet, ...open];
}

function coAuthorPoints(credited: PipelineSessionLook['aiCoAuthors']): LookPoint[] {
	return [...new Set(credited?.map(({ ai }) => ai))].map((ai) => ({
		fault: true,
		id: `co-author:${ai}`,
		kind: 'Found by aidd',
		pictures: [],
		text: 'GitHub would show it.',
		title: `A commit names ${ai} as its co-author.`,
	}));
}

const FIXED_TITLES: Record<string, string> = {
	'other-tasks': 'The changes to tasks.',
	'whole-work': 'Does it do what you asked?',
};

/** What a point was called, from its id alone: the version it stood in is gone. */
export function titleOfPoint(id: string): string {
	const [kind, ...rest] = id.split(':');
	if (kind === 'criterion') return rest.slice(2).join(':');
	if (kind === 'co-author') return `A commit names ${rest.join(':')} as its co-author.`;
	if (kind === 'extra') return 'Another point';
	return FIXED_TITLES[id] ?? rest.join(':');
}

/** The changes to tasks that were there before; new tasks are told in their fold. */
export function taskChanges({ recordChanges }: PipelineSessionLook): RecordChange[] {
	return recordChanges.filter(({ kind }) => kind !== 'new');
}

/** Why each task was changed, in the agent's words, by the task's id. */
export function changeReasons({ list }: PipelineSessionLook): ReadonlyMap<string, string> {
	return new Map(list?.recordNotes.map(({ record, why }) => [record, why]));
}

// The work's own task may be among them: an answer or a finding can change what it asks for.
function changedTitle(changes: readonly RecordChange[], { records }: PipelineSessionLook): string {
	const count = changes.length;
	const own = changes.filter(({ record }) => records.some(({ id }) => id === record)).length;
	if (own === 0)
		return `The run also changed ${count === 1 ? '1 other task' : `${count} other tasks`}.`;
	if (own < count) return `The run changed ${count} tasks, not only its own.`;
	return `The run changed what ${count === 1 ? 'its own task asks' : 'its own tasks ask'} for.`;
}

function taskPoints(look: PipelineSessionLook): LookPoint[] {
	const changes = taskChanges(look);
	if (changes.length === 0) return [];
	return [
		{
			changes,
			fault: false,
			id: 'other-tasks',
			kind: 'Only you can judge',
			pictures: [],
			text: 'Are these changes right?',
			title: changedTitle(changes, look),
		},
	];
}

function personPoints({ criteria }: LookList): LookPoint[] {
	return criteria
		.filter(({ result }) => result === 'person')
		.map((criterion) => ({
			...criterionPoint(criterion),
			fault: false,
			kind: 'Only you can judge',
			text: criterion.question ?? '',
		}));
}

function pointsToSee({ criteria }: LookList): LookPoint[] {
	return criteria
		.filter(({ pictures, result }) => result === 'met' && pictures.length > 0)
		.slice(0, SHOWN_TO_SEE)
		.map((criterion) => ({
			...criterionPoint(criterion),
			fault: false,
			kind: 'You can see it',
			text: 'The review says: met.',
			toSee: true,
		}));
}

const WHOLE_WORK: LookPoint = {
	fault: false,
	id: 'whole-work',
	kind: 'Only you can judge',
	pictures: [],
	text: 'The review left no list, so nothing here points at the places to look at.',
	title: 'Does it do what you asked?',
};

/** Every point of this version of the work, faults first; none when nothing needs a person. */
export function lookPoints(look: PipelineSessionLook): LookPoint[] {
	const { aiCoAuthors, list } = look;
	const found = coAuthorPoints(aiCoAuthors);
	if (list === null) return [...found, ...taskPoints(look), WHOLE_WORK];
	const asked = [...faultPoints(list), ...found, ...taskPoints(look), ...personPoints(list)];
	return asked.length === 0 ? [] : [...asked, ...pointsToSee(list)];
}

/** "15 of 17 met, 2 for you", for the fold with everything the review says. */
export function reviewCounts({ criteria }: LookList): string {
	const count = (result: Criterion['result']): number =>
		criteria.filter((criterion) => criterion.result === result).length;
	const [person, unmet] = [count('person'), count('not-met')];
	return [
		`${count('met')} of ${criteria.length} met`,
		...(unmet > 0 ? [`${unmet} not met`] : []),
		...(person > 0 ? [`${person} for you`] : []),
	].join(', ');
}
