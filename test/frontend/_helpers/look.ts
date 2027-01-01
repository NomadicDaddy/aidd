import type { PipelineSessionLook } from '../../../frontend/src/api/types.ts';

export type List = NonNullable<PipelineSessionLook['list']>;
export type Criterion = List['criteria'][number];

export function criterion(
	title: string,
	result: Criterion['result'],
	pictures: string[] = [],
): Criterion {
	return {
		number: 1,
		pictures,
		question: result === 'person' ? `${title}?` : undefined,
		reason: result === 'not-met' ? `${title} fails.` : undefined,
		record: 'one',
		result,
		title,
	};
}

/** Held work that is ready, with these criteria in its list; without a list for null. */
export function look(
	criteria: Criterion[] | null,
	extra: Partial<PipelineSessionLook> = {},
): PipelineSessionLook {
	const list: List = {
		afterLanding: [],
		answers: [],
		built: ['It'],
		criteria: criteria ?? [],
		findings: [],
		recordNotes: [],
		tests: [],
		verdict: 'Fine.',
	};
	return {
		aiCoAuthors: [],
		behind: false,
		branch: 'aidd/run-1',
		busy: false,
		command: 'aidd land',
		continuedBy: null,
		destination: { ref: 'refs/heads/main', tip: 'def' },
		dir: 'D:/copy',
		head: 'abc',
		landedAt: null,
		list: criteria === null ? null : list,
		madeAt: null,
		problems: [],
		question: null,
		recordChanges: [],
		records: [],
		taskOpen: false,
		unsaved: [],
		...extra,
	};
}
