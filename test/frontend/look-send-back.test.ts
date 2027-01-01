import { describe, expect, test } from 'bun:test';

import type { PipelineSessionLook, SessionRound } from '../../frontend/src/api/types.ts';

import { landBar } from '../../frontend/src/lib/landing.ts';
import {
	type LookAnswers,
	NO_ANSWERS,
	withText,
	withVerdict,
} from '../../frontend/src/lib/lookAnswers.ts';
import { lookPoints } from '../../frontend/src/lib/lookPoints.ts';
import { lookState } from '../../frontend/src/lib/lookState.ts';
import { pointsToJudge, settledName } from '../../frontend/src/lib/roundPoints.ts';
import { sendRefusal, toSend } from '../../frontend/src/lib/sending.ts';
import { criterion, type List, look } from './_helpers/look.ts';

const numbered = (title: string, result: 'met' | 'not-met' | 'person', number: number) => ({
	...criterion(title, result),
	number,
});

const first = look([
	numbered('Blue', 'person', 1),
	numbered('Large', 'person', 2),
	numbered('Fast', 'not-met', 3),
]);
const points = lookPoints(first);
const idOf = (title: string): string => {
	const point = points.find((one) => one.title === title);
	if (point === undefined) throw new Error(title);
	return point.id;
};

function bar(of: PipelineSessionLook, answers: LookAnswers, kind = 'ready_for_review') {
	const session = {
		completedTopLevelSteps: 1,
		outcome: { kind, parkedRecords: [], reason: 'Why.' },
		totalSteps: 4,
	} as unknown as Parameters<typeof lookState>[1];
	const state = lookState(of, session);
	return landBar({ answers, look: of, points: lookPoints(of), projectName: 'keep', state });
}

describe('sending', () => {
	const wrong = withText(NO_ANSWERS, idOf('Blue'), 'It is green.');

	test('takes the place of landing as soon as one point is written', () => {
		expect(bar(first, wrong)).toMatchObject({ blocked: undefined, offered: false, toSend: 1 });
		const two = { ...wrong, extra: ['And a logo', '  '] };
		expect(bar(first, two)).toMatchObject({ offered: false, toSend: 2 });
		expect(bar(first, NO_ANSWERS)).toMatchObject({ offered: true, toSend: 0 });
	});

	test('waits for an empty field and for another run, not for a project that moved on', () => {
		const empty = withVerdict(NO_ANSWERS, idOf('Blue'), 'wrong', '');
		expect(bar(first, empty)?.blocked).toBe('An empty field can’t be sent');
		const long = { ...wrong, extra: ['x'.repeat(10_000)] };
		expect(bar(first, long)?.blocked).toContain('too much text');
		expect(bar({ ...first, busy: true }, wrong)?.blocked).toContain('the other run');
		expect(bar({ ...first, behind: true }, wrong)?.blocked).toBeUndefined();
	});

	test('isn’t offered while the copy has unsaved files, but is for work that stopped halfway', () => {
		expect(bar({ ...first, unsaved: ['a.txt'] }, wrong)?.toSend).toBe(0);
		expect(bar(first, wrong, 'failed')?.toSend).toBe(1);
	});

	test('takes the texts as typed and the names of what is good', () => {
		const answers = withVerdict(wrong, idOf('Large'), 'good', '');
		expect(toSend({ ...answers, extra: ['', 'A logo'] }, points)).toEqual({
			points: [
				{ point: idOf('Blue'), text: 'It is green.', title: 'Blue' },
				{ point: 'extra:1', text: 'A logo', title: 'Another point' },
			],
			settled: ['criterion:one:2'],
		});
	});

	test('has words for a refusal', () => {
		const refusal = { detail: '', refusal: 'busy', sessionId: null } as const;
		expect(sendRefusal(refusal, 'keep')).toContain('working in keep');
		expect(sendRefusal({ detail: '', refusal: null, sessionId: 'p' }, 'keep')).toBeUndefined();
	});
});

describe('the second look', () => {
	const round: SessionRound = {
		points: [
			{ id: '1', point: idOf('Blue'), text: 'It is green.', title: 'Blue' },
			{ id: '2', point: 'extra:1', text: 'A logo', title: 'Another point' },
		],
		settled: ['criterion:one:2'],
	};
	const answered = (answers: List['answers'], of = first): PipelineSessionLook => ({
		...of,
		list: of.list && { ...of.list, answers },
	});
	const picture = '.aidd/reports/evidence/one/blue.png';

	test('asks about the points sent back, with what became of each', () => {
		const again = answered([
			{ changed: 'It is blue.', evidence: [picture, 'a.log'], id: '1' },
			{ evidence: [], id: '2', reason: 'There is no logo file.' },
		]);
		const [blue, logo, ...rest] = pointsToJudge(again, round);
		expect(blue).toMatchObject({
			fault: false,
			logs: ['a.log'],
			pictures: [picture],
			text: 'Changed: It is blue.',
			written: 'It is green.',
		});
		expect(logo).toMatchObject({ fault: true, text: 'Not changed: There is no logo file.' });
		// "Large" was good, in whatever words the review puts it now. "Fast" was never answered.
		expect(rest.map(({ title }) => title)).toEqual(['Fast']);
	});

	test('asks again about something good that the review now calls a fault', () => {
		const broken = look([numbered('Large enough', 'not-met', 2)]);
		const titles = pointsToJudge(answered([], broken), round).map(({ title }) => title);
		expect(titles).toContain('Large enough');
		const reworded = look([numbered('Large enough', 'person', 2)]);
		expect(pointsToJudge(answered([], reworded), round)).toHaveLength(2);
	});

	test('says so when nothing tells what became of a point', () => {
		const textOf = (of: PipelineSessionLook): string | undefined =>
			pointsToJudge(of, round)[0]?.text;
		expect(textOf(answered([]))).toBe('The review doesn’t say what became of it.');
		expect(textOf(look(null))).toBe('The run stopped before it could say what became of this.');
		expect(pointsToJudge(look(null), round)[0]?.fault).toBe(true);
		expect(pointsToJudge(look(null), round)).toHaveLength(2);
	});

	test('still asks about the points when the run failed and everything else was met', () => {
		const met = look([numbered('Blue', 'met', 1)]);
		const session = { outcome: { kind: 'failed', parkedRecords: [], reason: 'Why.' } };
		const failed = session as unknown as Parameters<typeof lookState>[1];
		expect(lookState(met, failed).asks).toBe(false);
		expect(lookState(met, failed, round)).toMatchObject({ asks: true, landable: true });
		expect(pointsToJudge(met, round)).toHaveLength(2);
	});

	test('keeps what was good before, and gives a new point a name of its own', () => {
		const again = pointsToJudge(answered([]), round);
		const sent = toSend({ ...NO_ANSWERS, extra: ['Another'] }, again, round);
		expect(sent.points[0]?.point).toBe('extra:2');
		expect(sent.settled).toEqual(['criterion:one:2']);
		expect(settledName({ ...points[0]!, fault: true, id: 'finding:A: b' })).toBe(
			'fault:finding:A: b',
		);
	});
});
