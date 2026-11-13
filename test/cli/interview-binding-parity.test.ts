import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { getProjectInterviewDetail } from '../../backend/src/services/interviewService.ts';
import {
	firstUnansweredQuestion,
	readInterviewQuestions,
	readResponseDocuments,
} from '../../cli/src/modes/interview-questions.ts';
import { bindResponseDocuments } from '../../shared/src/interview/response-files.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// The CLI and the panel must agree on which answer is a question's (Roger #47495): the panel once
// let an older category document shadow a newer answer, and the CLI ignored a recorded priority.

const doc = (bullets: string[], response: string) =>
	['# Q', '', '## Question', '', ...bullets, '', '## Response', '', response, ''].join('\n');

let dir = '';

beforeEach(async () => {
	dir = await testTempDir('interview-parity-');
	await mkdir(join(dir, '.aidd', 'responses'), { recursive: true });
});

afterEach(async () => {
	await removeTempTree(dir);
});

async function setUp(questions: string, files: Record<string, string>, index = ''): Promise<void> {
	await writeFile(join(dir, '.aidd', 'questions.md'), questions);
	if (index) await writeFile(join(dir, '.aidd', 'responses.md'), index);
	for (const [name, content] of Object.entries(files)) {
		await writeFile(join(dir, '.aidd', 'responses', name), content);
	}
}

/** Question number to answer text, as the CLI binds it and as the panel reports it. */
async function bothViews(): Promise<{ cli: Map<number, string>; panel: Map<number, string> }> {
	const questions = await readInterviewQuestions(join(dir, '.aidd', 'questions.md'));
	const documents = await readResponseDocuments(dir);
	const { answered } = bindResponseDocuments(questions, documents);
	const cli = new Map(
		[...answered].map(([number, path]) => [
			number,
			(documents.get(path) ?? '').split('## Response')[1]?.trim() ?? '',
		]),
	);
	const detail = await getProjectInterviewDetail(dir);
	const panel = new Map(
		detail.answeredQuestions.map((q) => [Number(q.id.replace('q-', '')), q.response]),
	);
	return { cli, panel };
}

describe('the CLI and the panel bind the same answer to each question', () => {
	test('a newer single answer beats an older category document, whichever the index links first', async () => {
		await setUp(
			'- **[HIGH]** One?\n- **[HIGH]** Two?\n- **[LOW]** Three?\n',
			{
				'response2.md': doc(
					['- **[HIGH]** Two?', '- **[LOW]** Three?'],
					'Old two and three.',
				),
				'response5.md': doc(['- **[HIGH]** Two?'], 'New two.'),
			},
			'| 2 | Two? | Done | [response5.md](responses/response5.md) |\n| 3 | Three? | Done | [response2.md](responses/response2.md) |\n',
		);
		const { cli, panel } = await bothViews();
		expect(cli.get(2)).toBe('New two.');
		expect(panel.get(2)).toBe('New two.');
		expect(panel.get(3)).toBe('Old two and three.');
		expect(panel).toEqual(cli);
	});

	test('a recorded priority picks between two bullets with the same prompt', async () => {
		await setUp('- **[HIGH]** Who decides?\n- **[LOW]** Who decides?\n', {
			'response7.md': doc(['- **[LOW]** Who decides?'], 'The lead.'),
		});
		const { cli, panel } = await bothViews();
		expect([...cli.keys()]).toEqual([2]);
		expect(panel).toEqual(cli);
		const questions = await readInterviewQuestions(join(dir, '.aidd', 'questions.md'));
		expect((await firstUnansweredQuestion(dir, questions))?.number).toBe(1);
	});
});
