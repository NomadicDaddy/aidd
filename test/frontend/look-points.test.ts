import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { PipelineSessionLook } from '../../frontend/src/api/types.ts';

import { changedPart } from '../../frontend/src/lib/changedPart.ts';
import {
	keepAnswers,
	NO_ANSWERS,
	progressLine,
	readAnswers,
	withText,
	withVerdict,
} from '../../frontend/src/lib/lookAnswers.ts';
import { lookPoints, reviewCounts } from '../../frontend/src/lib/lookPoints.ts';
import { lookState } from '../../frontend/src/lib/lookState.ts';

type List = NonNullable<PipelineSessionLook['list']>;
type Criterion = List['criteria'][number];
type Session = Parameters<typeof lookState>[1];

function criterion(title: string, result: Criterion['result'], pictures: string[] = []): Criterion {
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

function look(criteria: Criterion[] | null, extra: Partial<PipelineSessionLook> = {}) {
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
		branch: 'aidd/run-1',
		command: 'aidd land',
		dir: 'D:/copy',
		head: 'abc',
		landedAt: null,
		list: criteria === null ? null : list,
		madeAt: null,
		problems: [],
		recordChanges: [],
		records: [],
		unsaved: [],
		...extra,
	} satisfies PipelineSessionLook;
}

const titles = (of: PipelineSessionLook): string[] => lookPoints(of).map(({ title }) => title);

describe('the points to look at', () => {
	test('start with faults, then what only a person can judge, then up to four pictures', () => {
		const seen = ['a', 'b', 'c', 'd', 'e'].map((name) =>
			criterion(name, 'met', [`${name}.png`]),
		);
		const full = look([criterion('ask', 'person'), ...seen, criterion('unmet', 'not-met')], {
			aiCoAuthors: [1, 2].map((at) => ({
				ai: 'Claude',
				commit: `c${at}`,
				line: 'Co-Authored-By: Claude',
				subject: 's',
			})),
			recordChanges: [
				{ fields: [], kind: 'changed', record: 'x', title: 'X' },
				{ fields: [], kind: 'new', record: 'y', title: 'Y' },
			],
		});
		full.list?.findings.push(
			{ detail: 'Open.', pictures: [], state: 'open', title: 'left' },
			{ detail: 'Gone.', pictures: [], state: 'fixed', title: 'fixed' },
		);
		expect(titles(full)).toEqual([
			'unmet',
			'left',
			'A commit names Claude as its co-author.',
			'The run also changed 1 other task.',
			'ask',
			'a',
			'b',
			'c',
			'd',
		]);
		expect(lookPoints(full).map(({ fault }) => fault)).toEqual([
			...[true, true, true],
			...Array.from({ length: 6 }, () => false),
		]);
	});

	test('are one question without a list, and none when nothing needs a person', () => {
		expect(titles(look(null))).toEqual(['Does it do what you asked?']);
		expect(titles(look([criterion('a', 'met', ['a.png']), criterion('b', 'met')]))).toEqual([]);
	});

	test('are counted by result', () => {
		const list = look([criterion('a', 'met'), criterion('b', 'person')]).list;
		expect(list === null ? '' : reviewCounts(list)).toBe('1 of 2 met, 1 for you');
	});
});

describe('the answers', () => {
	test('can be chosen, changed and taken back, and a text stays with its point', () => {
		const good = withVerdict(NO_ANSWERS, 'a', 'good', '');
		expect(good.points['a']?.verdict).toBe('good');
		const wrong = withText(withVerdict(good, 'a', 'wrong', ''), 'a', 'Too small');
		expect(wrong.points['a']).toEqual({ text: 'Too small', verdict: 'wrong' });
		expect(withVerdict(wrong, 'a', 'good', '').points['a']?.text).toBe('Too small');
		expect(withVerdict(wrong, 'a', 'wrong', '').points).toEqual({});
		expect(withVerdict(NO_ANSWERS, 'a', 'wrong', 'It fails.').points['a']?.text).toBe(
			'It fails.',
		);
	});

	test('say how far one has come', () => {
		const ids = ['a', 'b'];
		expect(progressLine(NO_ANSWERS, ids)).toBe('2 of 2 left to look at');
		const empty = withVerdict(NO_ANSWERS, 'a', 'wrong', '');
		expect(progressLine(empty, ids)).toBe('Write what is wrong');
		const written = { ...withText(empty, 'a', 'x'), extra: ['more', ' '] };
		expect(progressLine(written, ids)).toBe('2 points written, 1 of 2 left to look at');
		const good = withVerdict(withVerdict(NO_ANSWERS, 'a', 'good', ''), 'b', 'good', '');
		expect(progressLine(good, ids)).toBe('Everything is good');
	});

	describe('in the browser', () => {
		const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
		const store = new Map<string, string>();
		beforeEach(() => {
			store.clear();
			Object.defineProperty(globalThis, 'localStorage', {
				configurable: true,
				value: {
					getItem: (key: string) => store.get(key) ?? null,
					setItem: (key: string, value: string) => {
						if (value.includes('full')) throw new Error('QuotaExceededError');
						store.set(key, value);
					},
				},
			});
		});
		afterEach(() => {
			if (before === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
			else Object.defineProperty(globalThis, 'localStorage', before);
		});

		test('belong to one session and one version', () => {
			const answers = withVerdict(NO_ANSWERS, 'a', 'good', '');
			expect(keepAnswers('s', 'v1', answers)).toBe(true);
			expect(readAnswers('s', 'v1')).toEqual(answers);
			expect(readAnswers('s', 'v2')).toEqual(NO_ANSWERS);
			expect(readAnswers('t', 'v1')).toEqual(NO_ANSWERS);
		});

		test('are none when they can’t be read, and say when they aren’t kept', () => {
			for (const text of [
				'{ torn',
				'[]',
				'{"points":{"a":{"verdict":"maybe"}},"extra":[]}',
			]) {
				store.set('aidd-look:s:v1', text);
				expect(readAnswers('s', 'v1')).toEqual(NO_ANSWERS);
			}
			expect(keepAnswers('s', 'v1', { ...NO_ANSWERS, extra: ['full'] })).toBe(false);
		});
	});
});

describe('where the work stands', () => {
	const session = (kind: string, reason = 'Why.') =>
		({
			completedTopLevelSteps: 1,
			outcome: { kind, parkedRecords: [], reason },
			totalSteps: 4,
		}) as unknown as Session;

	test('a question comes before the look, and a stop is said with what is done', () => {
		const at = (kind: string, landedAt: null | string = null) =>
			lookState({ landedAt }, session(kind));
		expect(at('ready_for_review')).toMatchObject({ asks: true, label: 'Ready for your look' });
		expect(at('waits_for_decision')).toMatchObject({
			asks: false,
			label: 'Needs your answer',
			note: { text: 'Why.' },
		});
		for (const kind of ['stopped', 'failed', 'completed_with_failures']) {
			const state = at(kind);
			expect(state).toMatchObject({ asks: true, label: 'Stopped halfway' });
			expect(state.note?.text).toStartWith('Why. 1 of 4 steps are done.');
		}
		expect(at('stopped', '2026-12-31')).toMatchObject({ asks: false, label: 'Landed' });
	});
});

describe('the changed part of a text', () => {
	test('is whole words between what both share', () => {
		expect(changedPart('It can be moved now.', 'It can be moved or copied now.')).toEqual({
			after: 'or copied ',
			before: '',
			end: 'now.',
			start: 'It can be moved ',
		});
		expect(changedPart('', 'New')).toMatchObject({ after: 'New', before: '' });
		expect(changedPart('same', 'same')).toMatchObject({ after: '', before: '', start: 'same' });
	});
});
