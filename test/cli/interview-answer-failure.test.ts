import { afterAll, expect, test } from 'bun:test';

import type { AgentEvent } from 'aidd-shared/backends/types';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createInterviewMode } from '../../cli/src/modes/interview.ts';
import { writeInterviewIndex } from '../../cli/src/modes/interview-questions.ts';
import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import {
	createOrchestratorTestContext,
	FakeBackend,
	plan,
	rootDir,
} from './_helpers/orchestrator-fixture.ts';

const { cleanup, makeStore } = createOrchestratorTestContext('interview-answer-failure');
afterAll(cleanup);

const question = { number: 1, priority: 'HIGH', text: 'Who signs off?' };
const nextQuestion = { number: 2, priority: 'HIGH', text: 'Who deploys?' };
const priorAnswer = Buffer.from(
	'# Question 1: Sign-off\r\n\r\n## Question\r\n\r\n- **[HIGH]** Who signs off?\r\n\r\n## Response\r\n\r\nThe release lead.\r\n',
);

async function projectWithQuestions(name: string, ...questions: (typeof question)[]) {
	const store = await makeStore(name);
	await writeFile(
		join(store.metadataDir, 'questions.md'),
		questions.map(({ priority, text }) => `- **[${priority}]** ${text}\n`).join(''),
	);
	return { projectDir: store.projectDir, store };
}

test('an exit-72 result without events does not create interview response artifacts', async () => {
	const context = await projectWithQuestions('empty-exit-72', question);
	const interviewPlan = plan(context.projectDir, ['--interview']);
	const mode = createInterviewMode(interviewPlan);
	const selectedWork = await mode.selectWork(context);
	const result = await mode.processResult(context, {
		events: [],
		exitCode: 72,
		filesModified: [],
		selectedWork,
		transcript: '',
	});

	expect(result).toMatchObject({
		complete: false,
		fatal: { exitCode: 72, stopReason: 'interview_question_1_agent_exit_72' },
	});
	expect(await readdir(context.store.metadataDir)).not.toContain('responses');
	expect(await readdir(context.store.metadataDir)).not.toContain('responses.md');
	expect((await createInterviewMode(interviewPlan).selectWork(context)).id).toBe('question-1');
});

test('the failed run rolls back the draft, restores earlier bytes, and a fresh run completes', async () => {
	const context = await projectWithQuestions('agent-draft', question, nextQuestion);
	const { projectDir, store } = context;
	const interviewPlan = plan(projectDir, ['--interview']);
	const responsesDir = join(store.metadataDir, 'responses');
	const priorPath = join(responsesDir, 'response2.md');
	const indexPath = join(store.metadataDir, 'responses.md');
	await mkdir(responsesDir);
	await writeFile(priorPath, priorAnswer);
	await writeInterviewIndex(projectDir, [question, nextQuestion]);
	const previousIndex = await readFile(indexPath);
	const backend = new FakeBackend(
		[{ exitCode: 72, filesModified: [], type: 'done' }],
		async () => {
			await writeFile(join(responsesDir, 'response3.md'), 'A partial answer');
			await writeFile(
				join(responsesDir, 'response9.md'),
				'## Question\n\n- **[HIGH]** Who deploys?\n\n## Response\n\nPartial answer\n',
			);
			await writeFile(priorPath, 'Agent overwrote the earlier answer');
			await writeFile(indexPath, 'Agent marked question 2 Done');
		},
	);

	expect(await runOrchestrator(interviewPlan, { backend, rootDir, store })).toBe(72);
	expect(backend.calls).toBe(1);
	expect(await readdir(responsesDir)).toEqual(['response2.md']);
	expect(await readFile(priorPath)).toEqual(priorAnswer);
	expect(await readFile(indexPath)).toEqual(previousIndex);
	expect(previousIndex.toString()).toContain('| 2 | Who deploys? | Pending | - |');
	expect((await createInterviewMode(interviewPlan).selectWork(context)).id).toBe('question-2');

	const fresh = new FakeBackend([
		{ chunk: 'The on-call engineer.', type: 'assistant_text' },
		{ exitCode: 0, filesModified: [], type: 'done' },
	]);
	expect(await runOrchestrator(interviewPlan, { backend: fresh, rootDir, store })).toBe(0);
	expect(fresh.calls).toBe(1);
	const saved = await readFile(join(responsesDir, 'response3.md'), 'utf8');
	expect(saved).toContain('## Question\n\n- **[HIGH]** Who deploys?');
	expect(saved).toContain('## Response\n\nThe on-call engineer.');
	expect(await readFile(indexPath, 'utf8')).toContain('| 2 | Who deploys? | Done |');
	expect(await readFile(priorPath)).toEqual(priorAnswer);
	expect((await createInterviewMode(interviewPlan).selectWork(context)).kind).toBe('none');
});

const failureCases: [string, AgentEvent[], number, string, string][] = [
	[
		'partial assistant text',
		[
			{ chunk: 'The release lead...', type: 'assistant_text' },
			{ exitCode: 72, filesModified: [], type: 'done' },
		],
		72,
		'agent_exit_72',
		'the agent exited with code 72',
	],
	[
		'clean exit without an answer',
		[{ exitCode: 0, filesModified: [], type: 'done' }],
		orchestratorExitCodes.missingResult,
		'missing_answer',
		'it produced no answer',
	],
	[
		'rate limit',
		[{ exitCode: orchestratorExitCodes.rateLimited, filesModified: [], type: 'done' }],
		orchestratorExitCodes.rateLimited,
		'agent_exit_74',
		'the agent exited with code 74',
	],
];

test.each(failureCases)(
	'%s stops the interview after one attempt',
	async (_name, events, exitCode, reason, detail) => {
		const { projectDir, store } = await projectWithQuestions(reason, question);
		const backend = new FakeBackend(events);
		const code = await runOrchestrator(plan(projectDir, ['--interview']), {
			backend,
			rootDir,
			store,
		});
		expect(code).toBe(exitCode);
		expect(backend.calls).toBe(1);
		const entries = (await readFile(join(store.metadataDir, 'runs.jsonl'), 'utf8')).trim();
		const entry = JSON.parse(entries) as {
			exitCode: number;
			stopReason: string;
			summary: string;
		};
		expect(entry).toMatchObject({ exitCode, stopReason: `interview_question_1_${reason}` });
		expect(entry.summary).toContain(`question 1 (Who signs off?) failed because ${detail}`);
		expect(entry.summary).not.toContain('answered');
		expect(await readdir(store.metadataDir)).not.toContain('responses');
		expect(await readdir(store.metadataDir)).not.toContain('responses.md');
	},
);

// The answer file the agent is pointed at, copied with its question but nothing under Response.
const emptyTemplate =
	'# Question 1: Who signs off?\n\n## Question\n\n- **[HIGH]** Who signs off?\n\n## Response\n\n';

async function runWithAnswerFile(name: string, written: string, events: AgentEvent[]) {
	const context = await projectWithQuestions(name, question);
	const { projectDir, store } = context;
	const interviewPlan = plan(projectDir, ['--interview']);
	const responsesDir = join(store.metadataDir, 'responses');
	await writeInterviewIndex(projectDir, [question]);
	const backend = new FakeBackend(events, async () => {
		await mkdir(responsesDir, { recursive: true });
		await writeFile(join(responsesDir, 'response1.md'), written);
	});
	const code = await runOrchestrator(interviewPlan, { backend, rootDir, store });
	expect(backend.calls).toBe(1);
	const index = await readFile(join(store.metadataDir, 'responses.md'), 'utf8');
	return { code, context, index, interviewPlan, responsesDir };
}

test('a clean exit leaving only an empty answer template stops with the question Pending', async () => {
	const run = await runWithAnswerFile('empty-template', emptyTemplate, [
		{ exitCode: 0, filesModified: [], type: 'done' },
	]);
	expect(run.code).toBe(orchestratorExitCodes.missingResult);
	expect(await readdir(run.context.store.metadataDir)).not.toContain('responses');
	expect(run.index).toContain('| 1 | Who signs off? | Pending | - |');
	const entries = await readFile(join(run.context.store.metadataDir, 'runs.jsonl'), 'utf8');
	expect(JSON.parse(entries.trim())).toMatchObject({
		stopReason: 'interview_question_1_missing_answer',
	});
	const fresh = await createInterviewMode(run.interviewPlan).selectWork(run.context);
	expect(fresh.id).toBe('question-1');
});

const answeredCases: [string, string, AgentEvent[]][] = [
	[
		'an empty template with an assistant answer',
		emptyTemplate,
		[
			{ chunk: 'The release lead.', type: 'assistant_text' },
			{ exitCode: 0, filesModified: [], type: 'done' },
		],
	],
	[
		'a plain Markdown answer file',
		'The release lead.\n',
		[{ exitCode: 0, filesModified: [], type: 'done' }],
	],
];

test.each(answeredCases)('%s records the answer', async (name, written, events) => {
	const run = await runWithAnswerFile(name.replaceAll(' ', '-'), written, events);
	expect(run.code).toBe(0);
	const saved = await readFile(join(run.responsesDir, 'response1.md'), 'utf8');
	expect(saved).toContain('## Response\n\nThe release lead.');
	expect(run.index).toContain('| 1 | Who signs off? | Done |');
});
