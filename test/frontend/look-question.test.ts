import { describe, expect, test } from 'bun:test';

import type { SessionRound } from '../../frontend/src/api/types.ts';

import { landBar, questionBar } from '../../frontend/src/lib/landing.ts';
import { type LookAnswers, NO_ANSWERS } from '../../frontend/src/lib/lookAnswers.ts';
import { lookState } from '../../frontend/src/lib/lookState.ts';
import {
	isChosen,
	ownAnswer,
	questionPoint,
	withChoice,
	withOwnAnswer,
} from '../../frontend/src/lib/question.ts';
import { pointsToJudge } from '../../frontend/src/lib/roundPoints.ts';
import { toSend } from '../../frontend/src/lib/sending.ts';
import { criterion, look } from './_helpers/look.ts';

const question = { choices: ['Keep it', 'Remove it'], question: 'What happens to the share?' };
const session = {
	completedTopLevelSteps: 1,
	outcome: { kind: 'waits_for_decision', parkedRecords: [], reason: 'It is undecided.' },
	totalSteps: 4,
} as unknown as Parameters<typeof lookState>[1];
const waiting = look([criterion('Blue', 'person')], { question });
const points = [questionPoint(question)];

function bar(answers: LookAnswers, of = waiting) {
	return landBar({
		answers,
		look: of,
		points,
		projectName: 'keep',
		state: lookState(of, session),
	});
}

const sent = (answers: LookAnswers) => toSend(answers, points).points;

describe('a question on the page', () => {
	test('comes alone, and without a question of its own the run’s reason is asked', () => {
		expect(lookState(waiting, session)).toMatchObject({
			asks: false,
			label: 'Needs your answer',
			landable: false,
			question,
		});
		expect(lookState(look([]), session).question).toEqual({
			choices: [],
			question: 'It is undecided.',
		});
	});

	test('sends the choice, which a second press takes back', () => {
		const kept = withChoice(NO_ANSWERS, 'Keep it');
		expect(isChosen(kept, 'Keep it')).toBe(true);
		expect(sent(kept)).toEqual([
			{ point: 'question', text: 'Keep it', title: question.question },
		]);
		const other = withChoice(kept, 'Remove it');
		expect([isChosen(other, 'Keep it'), isChosen(other, 'Remove it')]).toEqual([false, true]);
		expect(sent(withChoice(other, 'Remove it'))).toEqual([]);
	});

	test('keeps one’s own words beside a choice, also when they read like one', () => {
		const own = withOwnAnswer(withChoice(NO_ANSWERS, 'Keep it'), 'Remove it');
		expect(ownAnswer(own, question)).toEqual({ given: true, text: 'Remove it' });
		expect(isChosen(own, 'Remove it')).toBe(false);
		expect(sent(own)[0]?.text).toBe('Remove it');
		const back = withChoice(own, 'Keep it');
		expect(ownAnswer(back, question)).toEqual({ given: false, text: 'Remove it' });
		expect(sent(back)[0]?.text).toBe('Keep it');
		expect(ownAnswer(NO_ANSWERS, { ...question, choices: [] }).given).toBe(true);
	});

	test('can be sent once it is answered, and nothing can land', () => {
		const stands = { offered: false, question: true };
		expect(bar(NO_ANSWERS)).toMatchObject({ ...stands, line: 'Waiting for your answer' });
		expect(bar(NO_ANSWERS)?.blocked).toBeString();
		expect(bar(withOwnAnswer(NO_ANSWERS, ' '))?.blocked).toBe('An empty field can’t be sent');
		const ready = withChoice(NO_ANSWERS, 'Keep it');
		expect(bar(ready)).toMatchObject({ ...stands, blocked: undefined, toSend: 1 });
		expect(bar(ready, { ...waiting, busy: true })?.blocked).toContain('the other run');
		expect(bar(ready, { ...waiting, unsaved: ['a.ts'] })?.blocked).toBeString();
	});

	test('is followed by a look at the whole work, with what was answered', () => {
		const round: SessionRound = {
			points: [{ id: '1', point: 'question', text: 'Keep it', title: question.question }],
			settled: [],
		};
		const finished = look([criterion('Blue', 'person'), criterion('Seen', 'met', ['a.png'])]);
		const asked = pointsToJudge(finished, round);
		expect(asked.map(({ kind, title }) => [kind, title])).toEqual([
			['You answered this', question.question],
			['Only you can judge', 'Blue'],
			['You can see it', 'Seen'],
		]);
		expect(asked[0]?.written).toBe('Keep it');
	});

	test('is no fault when the review has nothing to add, as after an answer before any work', () => {
		const round: SessionRound = {
			points: [{ id: '1', point: 'question', text: 'Keep it', title: question.question }],
			settled: [],
		};
		expect(pointsToJudge(look([]), round)[0]).toMatchObject({ fault: false, text: '' });
	});

	test('needs no held work for its bar', () => {
		const nothing = { busy: false, unsaved: [] };
		expect(questionBar(NO_ANSWERS, question, nothing).blocked).toBe(
			'Choose one or write your own',
		);
		const open = { ...question, choices: [] };
		expect(questionBar(NO_ANSWERS, open, nothing).blocked).toBe('Write your answer');
		const ready = withChoice(NO_ANSWERS, 'Keep it');
		expect(questionBar(ready, question, nothing)).toMatchObject({
			blocked: undefined,
			offered: false,
			toSend: 1,
		});
	});
});
