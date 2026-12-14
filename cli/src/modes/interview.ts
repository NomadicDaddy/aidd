import type {
	ModeContext,
	ModeHandler,
	ModeResult,
	ModeSummary,
	SelectedWork,
} from 'aidd-shared/modes/types';
import type { AgentRunResult, StopReason } from 'aidd-shared/orchestrator/result';
import type { PromptPlan, RunPlan } from 'aidd-shared/plan/types';

import { questionTitle } from 'aidd-shared/interview/response-files';
import { metadataPath } from 'aidd-shared/metadata/paths';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { readFile } from 'node:fs/promises';
import { basename, relative } from 'node:path';

import {
	buildGenerateQuestionsDirective,
	buildGenerateQuestionsRetryDirective,
} from './interview-generate-questions.ts';
import {
	canonicalResponseDocument,
	exists,
	firstUnansweredQuestion,
	type InterviewQuestion,
	interviewQuestionsPath,
	nextResponsePath,
	rawInterviewAnswer,
	readInterviewQuestions,
	rollbackInterviewResponse,
	snapshotInterviewResponses,
	writeInterviewIndex,
	writeInterviewResponse,
} from './interview-questions.ts';

interface InterviewWorkData {
	question?: InterviewQuestion;
	questionsFile: string;
	/** The answer's file, chosen free when the question was selected. */
	responseFile?: string;
	totalQuestions: number;
}

interface GenerateQuestionsWorkData {
	generateQuestions: true;
	questionsFile: string;
}

type InterviewData = GenerateQuestionsWorkData | InterviewWorkData;

function isGenerateQuestionsData(
	data: InterviewData | undefined,
): data is GenerateQuestionsWorkData {
	return !!data && 'generateQuestions' in data && data.generateQuestions === true;
}

// Question generation retries the identical work item when the agent exits cleanly without
// creating the file, so an agent that misunderstands the deliverable would otherwise loop to
// max iterations (observed: 30 identical iterations, ~6.5M input tokens). Retries escalate
// the directive once, then the mode ends the run as flailing.
const maxGenerateQuestionAttempts = 3;

function failedAnswer(question: InterviewQuestion, exitCode: number): ModeResult {
	const noAnswer = exitCode === orchestratorExitCodes.success;
	const stopReason: StopReason = noAnswer
		? `interview_question_${question.number}_missing_answer`
		: `interview_question_${question.number}_agent_exit_${exitCode}`;
	const detail = noAnswer ? 'it produced no answer' : `the agent exited with code ${exitCode}`;
	return {
		artifacts: { questionNumber: question.number },
		complete: false,
		fatal: {
			exitCode: noAnswer ? orchestratorExitCodes.missingResult : exitCode,
			stopReason,
		},
		summary: `interview question ${question.number} (${questionTitle(question.text)}) failed because ${detail}`,
	};
}

export function createInterviewMode(plan: RunPlan): ModeHandler {
	let failedGenerateAttempts = 0;
	const responseSnapshots = new WeakMap<
		InterviewWorkData,
		Awaited<ReturnType<typeof snapshotInterviewResponses>>
	>();
	return {
		async buildPromptPlan(context: ModeContext, work: SelectedWork): Promise<PromptPlan> {
			const data = work.data as InterviewData | undefined;
			if (isGenerateQuestionsData(data)) {
				const relativeQuestionsFile = relative(
					context.projectDir,
					data.questionsFile,
				).replaceAll('\\', '/');
				return {
					...plan.prompt,
					customDirective:
						failedGenerateAttempts === 0
							? buildGenerateQuestionsDirective(relativeQuestionsFile)
							: buildGenerateQuestionsRetryDirective(
									data.questionsFile,
									relativeQuestionsFile,
									failedGenerateAttempts,
								),
					variables: {
						...plan.prompt.variables,
						metadataDir: metadataPath(context.projectDir),
					},
				};
			}
			if (!data?.question) return plan.prompt;
			return {
				...plan.prompt,
				variables: {
					...plan.prompt.variables,
					interviewFile: data.questionsFile,
					interviewQuestionNumber: data.question.number,
					...(data.question.priority
						? { interviewQuestionPriority: data.question.priority }
						: {}),
					interviewQuestionText: data.question.text,
					...(data.responseFile
						? { interviewResponseFile: basename(data.responseFile) }
						: {}),
					interviewTotalQuestions: data.totalQuestions,
					metadataDir: metadataPath(context.projectDir),
				},
			};
		},
		async isComplete(_context: ModeContext, result: ModeResult): Promise<boolean> {
			return result.complete;
		},
		name: 'interview',
		async processResult(context: ModeContext, result: AgentRunResult): Promise<ModeResult> {
			const data = result.selectedWork?.data as InterviewData | undefined;
			if (isGenerateQuestionsData(data)) {
				// Parse rather than merely stat: an empty or question-less file would count as
				// success here only to make the next run's selectWork throw on it.
				const questions = await readInterviewQuestions(data.questionsFile).catch(() => []);
				const generated = questions.length > 0;
				if (result.exitCode === 0 && !generated) failedGenerateAttempts++;
				if (!generated && failedGenerateAttempts >= maxGenerateQuestionAttempts) {
					return {
						artifacts: {
							questionsFile: data.questionsFile,
							questionsGenerated: false,
						},
						complete: false,
						fatal: {
							exitCode: orchestratorExitCodes.flailing,
							stopReason: 'flailing',
						},
						summary: `interview questions file was not created after ${failedGenerateAttempts} attempt(s); giving up (expected at ${data.questionsFile})`,
					};
				}
				return {
					artifacts: { questionsFile: data.questionsFile, questionsGenerated: generated },
					complete: result.exitCode === 0 && generated,
					summary: generated
						? 'interview questions generated'
						: 'interview questions generation attempted but no parseable questions file found',
				};
			}
			if (!data?.question) {
				return {
					artifacts: { selectedWork: result.selectedWork },
					complete: true,
					summary: 'interview has no unanswered questions',
				};
			}
			const responsePath =
				data.responseFile ?? (await nextResponsePath(context.projectDir, data.question));
			const written = await readFile(responsePath, 'utf8').catch(() => undefined);
			const answer =
				result.exitCode === orchestratorExitCodes.success
					? rawInterviewAnswer(result, written)
					: undefined;
			if (answer === undefined) {
				const before = responseSnapshots.get(data);
				if (before) {
					await rollbackInterviewResponse(
						context.projectDir,
						data.question,
						responsePath,
						before,
					);
				}
				return failedAnswer(data.question, result.exitCode);
			}
			// Always the canonical document, so the answer records its question in the reader's
			// grammar whatever the agent copied (cli-interview-response-docs-readable-by-panel).
			const { content, recorded } = canonicalResponseDocument(data.question, answer);
			if (!recorded) {
				console.warn(
					`[interview] the answer to question ${data.question.number} did not record its question; ${relative(context.projectDir, responsePath)} now records it as the questionnaire bullet.`,
				);
			}
			await writeInterviewResponse(responsePath, content);
			const questions = await readInterviewQuestions(data.questionsFile);
			await writeInterviewIndex(context.projectDir, questions);
			const nextQuestion = await firstUnansweredQuestion(context.projectDir, questions);
			return {
				artifacts: {
					questionNumber: data.question.number,
					responsePath,
					totalQuestions: data.totalQuestions,
				},
				complete: nextQuestion === undefined,
				summary: `interview answered question ${data.question.number}/${data.totalQuestions}`,
			};
		},
		async selectWork(context: ModeContext): Promise<SelectedWork> {
			const questionsFile = interviewQuestionsPath(context.projectDir, plan);
			if (!(await exists(questionsFile))) {
				return {
					data: {
						generateQuestions: true,
						questionsFile,
					} satisfies GenerateQuestionsWorkData,
					description: 'generate interview questions from codebase analysis',
					id: 'generate-questions',
					kind: 'generic',
				};
			}
			const questions = await readInterviewQuestions(questionsFile);
			const question = await firstUnansweredQuestion(context.projectDir, questions);
			if (!question) {
				return {
					data: { questionsFile, totalQuestions: questions.length },
					description: 'all interview questions answered',
					id: 'no-work',
					kind: 'none',
				};
			}
			const data: InterviewWorkData = {
				question,
				questionsFile,
				responseFile: await nextResponsePath(context.projectDir, question),
				totalQuestions: questions.length,
			};
			responseSnapshots.set(data, await snapshotInterviewResponses(context.projectDir));
			return {
				data,
				description: question.text,
				id: `question-${question.number}`,
				kind: 'generic',
			};
		},
		async summarize(_context: ModeContext, result: ModeResult): Promise<ModeSummary> {
			return { text: result.summary };
		},
	};
}
