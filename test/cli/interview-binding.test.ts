import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { parseResponses } from '../../backend/src/services/interview/responsesFile.ts';
import {
	canonicalResponseDocument,
	firstUnansweredQuestion,
	nextResponsePath,
	readInterviewQuestions,
	readResponseDocuments,
	writeInterviewIndex,
} from '../../cli/src/modes/interview-questions.ts';
import { bindResponseDocuments } from '../../shared/src/interview/response-files.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// rollshift's shape: an older questionnaire numbered its categories, so response2.md answers several
// of today's bullets, while today's questions.md numbers every bullet. Binding by file name linked
// row 2 to the category answer and never asked bullets 2-3
// (interview-answers-bind-by-question-not-filename).

const QUESTIONS = `# Questions

## Product

- **[HIGH]** Who are the stakeholders?
- **[HIGH]** What does the billing flow charge for?
- **[MEDIUM]** Which invoices are refundable?

## Quality

- **[LOW]** How is the release tested?
`;

const CATEGORY_ANSWER = `# Question 2: Business Logic

## Question

- **[HIGH]** What does the billing flow charge for?
- **[MEDIUM]** Which invoices are refundable?

## Response

Seats, and refunds within thirty days.
`;

const RETIRED_ANSWER = `# Question 9: Old

## Question

- **[LOW]** Which fax machine do we support?

## Response

None any more.
`;

let dir = '';

beforeEach(async () => {
	dir = await testTempDir('interview-binding-');
	await mkdir(join(dir, '.aidd', 'responses'), { recursive: true });
	await writeFile(join(dir, '.aidd', 'questions.md'), QUESTIONS);
	await writeFile(join(dir, '.aidd', 'responses', 'response2.md'), CATEGORY_ANSWER);
	await writeFile(join(dir, '.aidd', 'responses', 'response9.md'), RETIRED_ANSWER);
});

afterEach(async () => {
	await removeTempTree(dir);
});

const questions = () => readInterviewQuestions(join(dir, '.aidd', 'questions.md'));

describe('answers bind by the question they record, not by file name', () => {
	test('a category answer marks each bullet it records, and the next question is the first unanswered', async () => {
		const all = await questions();
		expect((await firstUnansweredQuestion(dir, all))?.number).toBe(1);
		await writeFile(
			join(dir, '.aidd', 'responses', 'response1.md'),
			canonicalResponseDocument(all[0]!, 'The finance team.').content,
		);
		// Bullets 2 and 3 are answered by response2.md, so bullet 4 comes next, not 2.
		expect((await firstUnansweredQuestion(dir, all))?.number).toBe(4);
	});

	test('the index links each answered bullet to the document that answers it, and lists the retired answer', async () => {
		await writeInterviewIndex(dir, await questions());
		const index = await readFile(join(dir, '.aidd', 'responses.md'), 'utf8');
		expect(index).toContain('| 1 | Who are the stakeholders? | Pending | - |');
		expect(index).toContain(
			'| 2 | What does the billing flow charge for? | Done | [response2.md](responses/response2.md) |',
		);
		expect(index).toContain(
			'| 3 | Which invoices are refundable? | Done | [response2.md](responses/response2.md) |',
		);
		expect(index).toContain('**Progress:** 2 / 4 questions answered');
		expect(index).toContain('## Unmatched answers');
		expect(index).toContain('- [response9.md](responses/response9.md)');
		// Kept as written.
		expect(await readFile(join(dir, '.aidd', 'responses', 'response9.md'), 'utf8')).toBe(
			RETIRED_ANSWER,
		);
	});

	test('a new answer never takes a name an older document uses', async () => {
		const all = await questions();
		expect(await nextResponsePath(dir, all[1]!)).toBe(
			join(dir, '.aidd', 'responses', 'response3.md'),
		);
		expect(await nextResponsePath(dir, all[3]!)).toBe(
			join(dir, '.aidd', 'responses', 'response4.md'),
		);
	});

	// Morticia #47492: two bullets folding to one text both get answered, one per recorded copy.
	test('two bullets with the same text are each answered by their own answer', () => {
		const repeated = [
			{ number: 1, priority: 'HIGH', text: 'Who signs off?' },
			{ number: 2, priority: 'LOW', text: 'Who signs off?' },
		];
		const doc = (n: number) =>
			canonicalResponseDocument({ ...repeated[n - 1]!, number: n }, `Answer ${n}.`).content;
		const { answered } = bindResponseDocuments(
			repeated,
			new Map([
				['responses/response1.md', doc(1)],
				['responses/response2.md', doc(2)],
			]),
		);
		expect([...answered.entries()].sort()).toEqual([
			[1, 'responses/response1.md'],
			[2, 'responses/response2.md'],
		]);
	});
});

describe('an answer file records its question in the grammar the panel reads', () => {
	test('the canonical document round-trips through the panel parser with priority, prompt and answer', async () => {
		const all = await questions();
		const agentWrote =
			'# Q\n\n## Question\n\nwho are the stakeholders\n\n## Response\n\nThe finance team.\n';
		const { content, recorded } = canonicalResponseDocument(all[0]!, agentWrote);
		expect(recorded).toBe(false);
		expect(content).toContain('- **[HIGH]** Who are the stakeholders?');
		const parsed = parseResponses('', new Map([['responses/response1.md', content]]));
		expect(parsed).toEqual([
			{
				file: 'responses/response1.md',
				priority: 'HIGH',
				prompt: 'Who are the stakeholders?',
				response: 'The finance team.',
			},
		]);
	});

	test('a historical category document still parses to one entry per bullet', () => {
		const parsed = parseResponses('', new Map([['responses/response2.md', CATEGORY_ANSWER]]));
		expect(parsed.map((entry) => [entry.priority, entry.prompt])).toEqual([
			['HIGH', 'What does the billing flow charge for?'],
			['MEDIUM', 'Which invoices are refundable?'],
		]);
	});

	test('an answer the agent recorded correctly is reported as recorded', async () => {
		const all = await questions();
		const documents = await readResponseDocuments(dir);
		const own = canonicalResponseDocument(all[1]!, documents.get('responses/response2.md')!);
		expect(own.recorded).toBe(true);
	});
});
