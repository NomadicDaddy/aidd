import { describe, expect, test } from 'bun:test';

import { metadataPath } from '../../shared/src/metadata/paths.ts';
import {
	markRunAnswered,
	questionFromText,
	readRunQuestion,
	runAnsweredBy,
	withoutQuestion,
	writeRunQuestion,
} from '../../shared/src/runs/run-question.ts';
import {
	ANSWER_TEXT_LIMIT,
	describePoints,
	isAnswerPoint,
	QUESTION_POINT,
	SENT_TEXT_LIMIT,
	stillTold,
	tooLongToSend,
} from '../../shared/src/runs/sent-rules.ts';
import { testTempDir } from '../_helpers/temp.ts';

const ASKED = { choices: ['Keep it', 'Remove it'], question: 'What happens to the share?' };
const line = (value: unknown): string => `AIDD_QUESTION: ${JSON.stringify(value)}`;

describe('the question a run ends with', () => {
	test('is the last one on a line of its own', () => {
		const text = `I stop here.\n${line({ question: 'Old?' })}\n\n  ${line(ASKED)}\nThat is all.`;
		expect(questionFromText(text)).toEqual(ASKED);
		expect(questionFromText(`The line is ${line(ASKED)}`)).toBeUndefined();
		expect(questionFromText('No question.')).toBeUndefined();
	});

	test('can be left out where the agent’s words are shown', () => {
		const text = `Parked: you decide.\n${line(ASKED)}\nNothing was built.`;
		expect(withoutQuestion(text)).toBe('Parked: you decide.\n\nNothing was built.');
		expect(withoutQuestion('No question.')).toBe('No question.');
		expect(withoutQuestion('Cut off.\nAIDD_QUESTION: {"question": "Wh')).not.toContain(
			'AIDD_QUESTION',
		);
	});

	test('keeps its text when the choices don’t fit on buttons', () => {
		for (const choices of [
			undefined,
			['Only one'],
			['a', 'b', 'c', 'd', 'e'],
			['a', 'b'.repeat(81)],
		])
			expect(questionFromText(line({ ...ASKED, choices }))).toEqual({
				choices: [],
				question: ASKED.question,
			});
		expect(questionFromText(line({ choices: ASKED.choices }))).toBeUndefined();
		expect(questionFromText('AIDD_QUESTION: {"question": broken}')).toBeUndefined();
	});

	test('is kept beside the run, and so is that it was answered', async () => {
		const projectDir = await testTempDir('run-question');
		expect(await readRunQuestion(projectDir, 'run_1')).toBeUndefined();
		await writeRunQuestion(projectDir, 'run_1', ASKED);
		expect(await readRunQuestion(projectDir, 'run_1')).toEqual(ASKED);
		expect(await runAnsweredBy(projectDir, 'run_1')).toBeUndefined();
		await markRunAnswered(projectDir, 'run_1', 'pipe_2');
		expect(await runAnsweredBy(projectDir, 'run_1')).toBe('pipe_2');
		await Bun.write(
			metadataPath(projectDir, 'reports', 'evidence', 'runs', 'run_1', 'answered.json'),
			'{ torn',
		);
		expect(await runAnsweredBy(projectDir, 'run_1')).toBeUndefined();
		expect(await runAnsweredBy(projectDir, 'run_2')).toBeUndefined();
	});

	test('is named as a question where its answer is handed on', () => {
		const answer = { id: '1', point: QUESTION_POINT, text: 'Keep it', title: ASKED.question };
		expect(describePoints([answer])).toBe(
			'- `1` answers the question "What happens to the share?":\n  > Keep it',
		);
		expect(isAnswerPoint(`${QUESTION_POINT}:pipe_1`)).toBe(true);
		expect(isAnswerPoint('criterion:one:1:question')).toBe(false);
	});

	test('only an earlier answer gives way to the new one, not a point with the same title', () => {
		const point = { point: 'whole-work', title: ASKED.question };
		const earlier = { point: `${QUESTION_POINT}:pipe_1`, title: ASKED.question };
		const other = { ...earlier, title: 'Which color?' };
		expect(stillTold([earlier, point, other], ASKED.question)).toEqual([point, other]);
	});

	test('the limit counts all a prompt gets, and leaves an answer room beside a full round', () => {
		const point = { point: 'whole-work', text: 'No.', title: 'x'.repeat(400) };
		expect(tooLongToSend(Array.from({ length: 20 }, () => point))).toBe(false);
		expect(tooLongToSend(Array.from({ length: 30 }, () => point))).toBe(true);
		expect(tooLongToSend([{ ...point, text: '\n'.repeat(SENT_TEXT_LIMIT / 4) }])).toBe(true);
		const full = { ...point, text: 'x'.repeat(SENT_TEXT_LIMIT - 500) };
		const answer = { point: QUESTION_POINT, text: 'Keep it', title: 'y'.repeat(2000) };
		expect(tooLongToSend([full])).toBe(false);
		expect(tooLongToSend([answer, full])).toBe(false);
		expect(tooLongToSend([{ ...full, text: '"\\'.repeat(SENT_TEXT_LIMIT / 4) }])).toBe(true);
		expect(tooLongToSend([{ ...answer, text: 'x'.repeat(ANSWER_TEXT_LIMIT) }])).toBe(true);
	});
});
