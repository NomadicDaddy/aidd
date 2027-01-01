// What a run asked, as the one point on the page. The answer is kept and sent like the text of any other
// point; what the person wrote themselves stays beside it, so a choice never loses it.

import { QUESTION_POINT } from 'aidd-shared/runs/sent-rules';

import type { PipelineSessionLook } from '../api/types.ts';
import type { LookAnswers } from './lookAnswers.ts';
import type { LookPoint } from './lookPoints.ts';

export type Question = NonNullable<PipelineSessionLook['question']>;

const OWN = `${QUESTION_POINT}-own`;

export function questionPoint({ question }: Question): LookPoint {
	return {
		fault: false,
		id: QUESTION_POINT,
		kind: 'A run asked this',
		pictures: [],
		text: '',
		title: question,
	};
}

const answersInOwnWords = ({ points }: LookAnswers): boolean => points[OWN]?.verdict === 'wrong';

/** Whether this choice is the answer. */
export function isChosen(answers: LookAnswers, choice: string): boolean {
	const answer = answers.points[QUESTION_POINT];
	return !answersInOwnWords(answers) && answer?.verdict === 'wrong' && answer.text === choice;
}

/** The person's own words, and whether they are the answer: they are when there is no choice. */
export function ownAnswer(
	answers: LookAnswers,
	{ choices }: Question,
): { given: boolean; text: string } {
	const given = choices.length === 0 || answersInOwnWords(answers);
	return { given, text: answers.points[OWN]?.text ?? '' };
}

/** Choose an answer, or take it back by choosing it again. */
export function withChoice(answers: LookAnswers, choice: string): LookAnswers {
	const chosen = { text: choice, verdict: 'wrong' } as const;
	const taken = isChosen(answers, choice);
	const text = answers.points[OWN]?.text ?? '';
	return {
		...answers,
		points: {
			...answers.points,
			[OWN]: { text, verdict: null },
			[QUESTION_POINT]: taken ? { text: choice, verdict: null } : chosen,
		},
	};
}

/** Answer in one's own words. */
export function withOwnAnswer(answers: LookAnswers, text: string): LookAnswers {
	const own = { text, verdict: 'wrong' } as const;
	return { ...answers, points: { ...answers.points, [OWN]: own, [QUESTION_POINT]: own } };
}
