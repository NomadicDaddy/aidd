import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { PipelineSessionLook } from '../../frontend/src/api/types.ts';

import {
	landBar,
	landingObstacle,
	refusalText,
	taskLine,
	unmetTitles,
} from '../../frontend/src/lib/landing.ts';
import {
	earlierAnswers,
	keepAnswers,
	type LookAnswers,
	NO_ANSWERS,
	withText,
	withVerdict,
} from '../../frontend/src/lib/lookAnswers.ts';
import { lookPoints, titleOfPoint } from '../../frontend/src/lib/lookPoints.ts';
import { lookState } from '../../frontend/src/lib/lookState.ts';
import { LAND_REFUSALS } from '../../shared/src/runs/land-report.ts';
import { criterion, look } from './_helpers/look.ts';

type Session = Parameters<typeof lookState>[1];

const ended = (kind: string): Session =>
	({
		completedTopLevelSteps: 1,
		outcome: { kind, parkedRecords: [], reason: 'Why.' },
		totalSteps: 4,
	}) as unknown as Session;

function bar(of: PipelineSessionLook, answers: LookAnswers, kind = 'ready_for_review') {
	return landBar({
		answers,
		look: of,
		points: lookPoints(of),
		projectName: 'keep',
		state: lookState(of, ended(kind)),
	});
}

const good = (of: PipelineSessionLook): LookAnswers =>
	lookPoints(of).reduce((now, { id }) => withVerdict(now, id, 'good', ''), NO_ANSWERS);

describe('the bar', () => {
	const two = look([criterion('a', 'person'), criterion('b', 'person')]);
	const [first = ''] = lookPoints(two).map(({ id }) => id);

	test('offers "Land it", filled only once every point is good', () => {
		expect(bar(two, NO_ANSWERS)).toMatchObject({
			blocked: undefined,
			filled: false,
			line: '2 of 2 left to look at',
			offered: true,
		});
		expect(bar(two, withVerdict(NO_ANSWERS, first, 'good', ''))?.filled).toBe(false);
		expect(bar(two, good(two))).toMatchObject({ filled: true, line: 'Everything is good' });
	});

	test('offers no landing once something is wrong or a point was added', () => {
		expect(bar(two, withText(good(two), first, 'Too small.'))?.offered).toBe(false);
		expect(bar(two, { ...good(two), extra: ['The title.'] })?.offered).toBe(false);
		expect(bar(two, { ...good(two), extra: [' '] })?.offered).toBe(true);
	});

	test('says so when nothing is left to look at, and when the work isn’t finished', () => {
		expect(bar(look([criterion('a', 'met')]), NO_ANSWERS)).toMatchObject({
			filled: true,
			line: 'Nothing left to look at',
		});
		expect(bar(two, good(two), 'stopped')).toMatchObject({ filled: false, offered: true });
	});

	test('offers no landing while a question waits or changes are unsaved, and is gone once the work has landed', () => {
		expect(bar(two, NO_ANSWERS, 'waits_for_decision')?.offered).toBe(false);
		expect(bar(look([], { landedAt: '2026-12-31' }), NO_ANSWERS)).toBeUndefined();
		expect(bar({ ...two, unsaved: ['a.ts'] }, good(two))?.offered).toBe(false);
	});

	test('is off with the reason while something stands in the way, and comes back by itself', () => {
		for (const stands of [{ behind: true }, { busy: true }, { destination: null }]) {
			const stuck = { ...two, ...stands };
			expect(bar(stuck, good(two))?.blocked).toBe(landingObstacle(stuck, 'keep')?.short);
			expect(bar(stuck, good(two))?.blocked).toBeString();
			expect(lookState(stuck, ended('ready_for_review')).label).toBe('Can’t land yet');
		}
		expect(bar(two, good(two))?.blocked).toBeUndefined();
		// Bringing the work up to date comes first: waiting for the other run would not be enough.
		expect(landingObstacle({ ...two, behind: true, busy: true }, 'keep')?.title).toContain(
			'has changed',
		);
	});
});

describe('the words around landing', () => {
	test('there are some for every refusal, and aidd’s own only where they say more', () => {
		const at = (refusal: Parameters<typeof refusalText>[0]['refusal']) =>
			refusalText({ detail: 'raw', landed: false, refusal, taskOpen: false }, 'keep');
		for (const refusal of [...LAND_REFUSALS, 'question', 'unsaved'] as const) {
			const said = at(refusal);
			expect(said?.text).toMatch(/^[A-Zk].*\.$/u);
			expect(said?.detail).toBe(refusal === 'unfinished-publication' ? 'raw' : undefined);
		}
		expect(at('failed')?.detail).toBe('raw');
		expect(at(null)).toBeUndefined();
	});

	test('the question names the task and what the review calls not met', () => {
		const record = (title: string) => ({ closes: true, description: '', id: title, title });
		expect(taskLine(look([]))).toBeUndefined();
		expect(taskLine(look([], { records: [record('Sort')] }))).toBe(
			'The task “Sort” is closed.',
		);
		expect(taskLine(look([], { records: [record('Sort'), record('Find')] }))).toBe(
			'These tasks are closed: “Sort”, “Find”.',
		);
		expect(unmetTitles(look([criterion('a', 'not-met'), criterion('b', 'met')]))).toEqual([
			'a',
		]);
	});
});

describe('answers to an earlier version', () => {
	const store = new Map<string, string>();
	const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
	beforeEach(() => {
		store.clear();
		const storage = new Proxy(
			{
				getItem: (key: string) => store.get(key) ?? null,
				setItem: (key: string, value: string) => void store.set(key, value),
			},
			{
				getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true }),
				ownKeys: () => [...store.keys()],
			},
		);
		Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
	});
	afterEach(() => {
		if (before === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
		else Object.defineProperty(globalThis, 'localStorage', before);
	});

	test('are found for the same session only, with the point’s title, and leave out empty ones', () => {
		const point = lookPoints(look([criterion('It sorts: by name', 'person')]))[0]?.id ?? '';
		const said = withText(NO_ANSWERS, point, 'By date.');
		keepAnswers('s', 'v1', {
			...withVerdict(withVerdict(said, 'x', 'good', ''), 'x', 'good', ''),
			extra: ['', 'The title.'],
		});
		keepAnswers('s', 'v2', withText(NO_ANSWERS, point, 'now'));
		keepAnswers('t', 'v1', withText(NO_ANSWERS, point, 'other'));
		expect(earlierAnswers('s', 'v2')).toEqual({
			extra: ['The title.'],
			points: [{ id: point, text: 'By date.', verdict: 'wrong' }],
		});
		expect(titleOfPoint(point)).toBe('It sorts: by name');
	});

	test('every kind of point is named as it was', () => {
		const full = look([criterion('ask', 'person'), criterion('unmet', 'not-met')], {
			aiCoAuthors: [{ ai: 'Claude', commit: 'c', line: 'l', subject: 's' }],
			recordChanges: [{ fields: [], kind: 'changed', record: 'x', title: 'X' }],
		});
		full.list?.findings.push({ detail: 'd', pictures: [], state: 'open', title: 'left: 2' });
		const named = lookPoints(full).map(({ id }) => titleOfPoint(id));
		expect(named).toEqual([
			'unmet',
			'left: 2',
			'A commit names Claude as its co-author.',
			'The changes to tasks.',
			'ask',
		]);
		expect(lookPoints(look(null)).map(({ id }) => titleOfPoint(id))).toEqual([
			'Does it do what you asked?',
		]);
	});
});
