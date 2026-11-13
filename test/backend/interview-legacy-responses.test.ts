import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { parseResponses } from '../../backend/src/services/interview/responsesFile.ts';
import {
	getProjectInterviewDetail,
	submitProjectInterviewAnswer,
} from '../../backend/src/services/interviewService.ts';

import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

const QUESTIONS = `- **[HIGH]** What is the primary goal of this project?
- **[MED]** What is the target audience?
- **[LOW]** What color scheme do you prefer?
`;

const LEGACY_INDEX = `# Interview Responses

| # | Question | Status | Response |
|---|----------|--------|----------|
| 1 | Product intent | Done | [response1.md](responses/response1.md) |
| 2 | Visual direction | Done | [response2.md](responses/response2.md) |

**Progress:** 2 / 2 questions answered
`;

function responseDocument(questionLines: string[], response: string): string {
	return [
		'# Question',
		'',
		'## Question',
		'',
		...questionLines,
		'',
		'## Response',
		'',
		response,
		'',
	].join('\n');
}

function legacyDocuments(): Map<string, string> {
	return new Map([
		[
			'responses/response1.md',
			responseDocument(
				[
					'- **[HIGH]** What is the primary goal of this project?',
					'- **[MED]** What is the target audience?',
				],
				'Build a focused product for developers.',
			),
		],
		[
			'responses/response2.md',
			responseDocument(['- **[LOW]** What color scheme do you prefer?'], 'Blue and slate.'),
		],
	]);
}

async function setupLegacyProject(): Promise<string> {
	const dir = await testTempDir('interview-legacy-');
	const metadataDir = join(dir, '.aidd');
	const responsesDir = join(metadataDir, 'responses');
	await mkdir(responsesDir, { recursive: true });
	await writeFile(join(metadataDir, 'questions.md'), QUESTIONS, 'utf8');
	await writeFile(join(metadataDir, 'responses.md'), LEGACY_INDEX, 'utf8');
	for (const [path, content] of legacyDocuments()) {
		await writeFile(join(metadataDir, ...path.split('/')), content, 'utf8');
	}
	return dir;
}

describe('legacy interview responses', () => {
	test('parses linked CLI documents without mistaking table snippets for answers', () => {
		// Bind order: a document recording one question, then one recording several.
		expect(parseResponses(LEGACY_INDEX, legacyDocuments())).toEqual([
			{
				file: 'responses/response2.md',
				priority: 'LOW',
				prompt: 'What color scheme do you prefer?',
				response: 'Blue and slate.',
			},
			{
				file: 'responses/response1.md',
				priority: 'HIGH',
				prompt: 'What is the primary goal of this project?',
				response: 'Build a focused product for developers.',
			},
			{
				file: 'responses/response1.md',
				priority: 'MED',
				prompt: 'What is the target audience?',
				response: 'Build a focused product for developers.',
			},
		]);
	});

	test('ignores response links outside the canonical response directory grammar', () => {
		const index = '| 1 | Unsafe | Done | [secret.md](../secret.md) |';
		expect(parseResponses(index, new Map([['../secret.md', 'secret']]))).toEqual([]);
	});

	test('loads every linked answer and migrates without losing untouched responses', async () => {
		const dir = await setupLegacyProject();
		try {
			const initial = await getProjectInterviewDetail(dir);
			expect(initial.answered).toBe(3);
			expect(initial.total).toBe(3);
			expect(initial.unanswered).toEqual([]);

			const updated = await submitProjectInterviewAnswer(dir, {
				answer: 'Slate with accessible contrast.',
				questionId: 'q-3',
			});
			const byId = new Map(
				updated.answeredQuestions.map((question) => [question.id, question]),
			);
			expect(byId.get('q-1')?.response).toBe('Build a focused product for developers.');
			expect(byId.get('q-2')?.response).toBe('Build a focused product for developers.');
			expect(byId.get('q-3')?.response).toBe('Slate with accessible contrast.');
		} finally {
			await removeTempTree(dir);
		}
	});

	test('re-answering a question in a shared document moves the other answer out and overwrites no other document', async () => {
		// q-2's answer lives in response1.md with q-1's, and response2.md answers q-3. Saving q-2
		// replaces response1.md, moves q-1 to the next free file first, and leaves response2.md alone.
		const dir = await setupLegacyProject();
		try {
			const metadataDir = join(dir, '.aidd');
			const response2 = await readFile(
				join(metadataDir, 'responses', 'response2.md'),
				'utf8',
			);
			const updated = await submitProjectInterviewAnswer(dir, {
				answer: 'Everyone.',
				questionId: 'q-2',
			});
			const byId = new Map(updated.answeredQuestions.map((q) => [q.id, q.response]));
			expect(byId.get('q-1')).toBe('Build a focused product for developers.');
			expect(byId.get('q-2')).toBe('Everyone.');
			expect(byId.get('q-3')).toBe('Blue and slate.');
			expect(await readFile(join(metadataDir, 'responses', 'response2.md'), 'utf8')).toBe(
				response2,
			);
			expect(
				await readFile(join(metadataDir, 'responses', 'response3.md'), 'utf8'),
			).toContain('- **[HIGH]** What is the primary goal of this project?');
		} finally {
			await removeTempTree(dir);
		}
	});

	test('binds an older CLI document, whose question is plain text, by that text', async () => {
		// An older CLI wrote `## Question` as plain text, and the agent that wrote the file may not
		// have copied it exactly ("Q1: " dropped here). The text binds it, with the label ignored;
		// the file's number does not (interview-answers-bind-by-question-not-filename).
		const dir = await testTempDir('interview-numbered-');
		try {
			const metadataDir = join(dir, '.aidd');
			await mkdir(join(metadataDir, 'responses'), { recursive: true });
			await writeFile(
				join(metadataDir, 'questions.md'),
				'- **[CRITICAL]** Q1: What is v1?\n- **[HIGH]** Q2: Who reads it?\n- **[NICE]** Q3: Why?\n',
				'utf8',
			);
			await writeFile(
				join(metadataDir, 'responses.md'),
				[
					'| 1 | Q1: What is v1? | Done | [response1.md](responses/response1.md) |',
					'| 2 | Q2: Who reads it? | Pending | - |',
					'| 3 | Q3: Why? | Done | [response3.md](responses/response3.md) |',
					'',
				].join('\n'),
				'utf8',
			);
			await writeFile(
				join(metadataDir, 'responses', 'response1.md'),
				responseDocument(['What is v1?'], 'A working panel.'),
				'utf8',
			);
			await writeFile(
				join(metadataDir, 'responses', 'response3.md'),
				responseDocument(['Q3: Why?'], 'Because.'),
				'utf8',
			);

			const detail = await getProjectInterviewDetail(dir);
			expect(detail.answered).toBe(2);
			expect(detail.unanswered.map((question) => question.id)).toEqual(['q-2']);

			// A panel save keeps both CLI answers rather than dropping what it could not bind.
			const updated = await submitProjectInterviewAnswer(dir, {
				answer: 'Phillip.',
				questionId: 'q-2',
			});
			const byId = new Map(
				updated.answeredQuestions.map((question) => [question.id, question.response]),
			);
			expect(byId).toEqual(
				new Map([
					['q-1', 'A working panel.'],
					['q-2', 'Phillip.'],
					['q-3', 'Because.'],
				]),
			);
		} finally {
			await removeTempTree(dir);
		}
	});

	test('matches linked prompts across typographic punctuation changes', async () => {
		const dir = await testTempDir('interview-legacy-punctuation-');
		try {
			const metadataDir = join(dir, '.aidd');
			await mkdir(join(metadataDir, 'responses'), { recursive: true });
			await writeFile(
				join(metadataDir, 'questions.md'),
				'- **[HIGH]** Is this hand-built — and does build → serve remain accurate?\n',
				'utf8',
			);
			await writeFile(
				join(metadataDir, 'responses.md'),
				'| 1 | Build | Done | [response1.md](responses/response1.md) |\n',
				'utf8',
			);
			await writeFile(
				join(metadataDir, 'responses', 'response1.md'),
				responseDocument(
					['- **[HIGH]** Is this hand-built -- and does build -> serve remain accurate?'],
					'Yes.',
				),
				'utf8',
			);

			const detail = await getProjectInterviewDetail(dir);
			expect(detail.answered).toBe(1);
			expect(detail.unanswered).toEqual([]);
			expect(detail.answeredQuestions[0]?.response).toBe('Yes.');
		} finally {
			await removeTempTree(dir);
		}
	});
});
