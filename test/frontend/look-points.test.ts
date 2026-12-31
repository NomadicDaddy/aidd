import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { PipelineSessionLook } from '../../frontend/src/api/types.ts';

import { changedPart } from '../../frontend/src/lib/changedPart.ts';
import {
	isAnswered,
	keepAnswers,
	NO_ANSWERS,
	progressLine,
	readAnswers,
	versionKey,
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
		const back = withVerdict(wrong, 'a', 'wrong', '');
		expect(back.points['a']).toEqual({ text: 'Too small', verdict: null });
		expect(isAnswered(back, 'a')).toBe(false);
		expect(withVerdict(back, 'a', 'wrong', 'Other').points['a']?.text).toBe('Too small');
		const fine = withVerdict(NO_ANSWERS, 'a', 'good', 'It fails.');
		expect(withVerdict(fine, 'a', 'wrong', 'It fails.').points['a']?.text).toBe('It fails.');
		expect(withVerdict(NO_ANSWERS, 'a', 'wrong', 'It fails.').points['a']?.text).toBe(
			'It fails.',
		);
	});

	test('say how far one has come', () => {
		const ids = ['a', 'b'];
		const taken = withVerdict(withVerdict(NO_ANSWERS, 'a', 'good', ''), 'a', 'good', '');
		expect(progressLine(taken, ids)).toBe('2 of 2 left to look at');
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

		// Two sessions can stand at one commit. The page starts anew for each, or the answers of the
		// first would show in the second and be saved there.
		test('start anew on the page of another session at the same commit', async () => {
			expect(versionKey('s', 'v1')).not.toBe(versionKey('t', 'v1'));
			const page = await Bun.file(
				'frontend/src/pages/pipelineSessions/PipelineSessionReportPage.tsx',
			).text();
			expect(page).toMatch(
				/<SessionLookView\s+key=\{versionKey\(session\.id, look\.head\)\}/u,
			);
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
	const session = (kind: string, reason = 'Why.', done = 1) =>
		({
			completedTopLevelSteps: done,
			outcome: { kind, parkedRecords: [], reason },
			totalSteps: 4,
		}) as unknown as Session;

	test('a question comes before the look, and a stop is said with what is done', () => {
		const at = (kind: string, landedAt: null | string = null) =>
			lookState(look(null, { landedAt }), session(kind));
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

	test('steps are counted only when some are missing', () => {
		expect(lookState(look(null), session('stopped', 'Stopped.', 4)).note?.text).toBe(
			'The run stopped. What was built until then is below.',
		);
	});

	test('no landing is named while a question waits or changes are unsaved', () => {
		const met = [criterion('a', 'met')];
		const [ready, asked] = [session('ready_for_review'), session('waits_for_decision')];
		expect(lookState(look(met), ready)).toMatchObject({ asks: true, landable: true });
		expect(lookState(look(met), asked).landable).toBe(false);
		expect(lookState(look(met, { unsaved: ['a.ts'] }), ready)).toMatchObject({
			asks: false,
			label: 'Stopped halfway',
			landable: false,
		});
		const open = look([criterion('a', 'person')], { unsaved: ['a.ts'] });
		expect(lookState(open, ready)).toMatchObject({ asks: true, landable: false });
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
