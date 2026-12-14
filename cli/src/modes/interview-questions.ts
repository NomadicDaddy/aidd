import type { AgentRunResult } from 'aidd-shared/orchestrator/result';
import type { RunPlan } from 'aidd-shared/plan/types';

import { parseQuestionBullets } from 'aidd-shared/interview/question-bullets';
import {
	bindResponseDocuments,
	freeResponseFileName,
	type IndexedQuestion,
	isEmptyResponseDocument,
	questionKey,
	questionTitle,
	recordedQuestions,
	recordedResponse,
	renderInterviewIndex,
	renderResponseDocument,
	RESPONSE_FILE_NAME,
} from 'aidd-shared/interview/response-files';
import { writeFileAtomic } from 'aidd-shared/lib/atomicWrite';
import { METADATA_DIR, metadataPath } from 'aidd-shared/metadata/paths';
import { mkdir, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

// Interview question parsing, response persistence, and index rendering. Split out of interview.ts
// so the ModeHandler wiring and these pure file/format helpers stay in separate, headroom-having
// modules under the 300-line cap.

export type InterviewQuestion = IndexedQuestion;

export function interviewQuestionsPath(projectDir: string, plan: RunPlan): string {
	const configured = plan.prompt.variables.interviewFile;
	return resolve(
		projectDir,
		typeof configured === 'string' ? configured : `${METADATA_DIR}/questions.md`,
	);
}

/**
 * The questionnaire format the panel reads (`- **[PRIORITY]** prompt` bullets, wrapped lines
 * joined) comes first, so a CLI interview numbers questions exactly as the panel does, and keeps
 * each bullet's priority so its answer records the bullet. A file written as one `## ` section per
 * question, or as bare question lines, is still read, without priorities.
 */
export async function readInterviewQuestions(path: string): Promise<InterviewQuestion[]> {
	const content = await readFile(path, 'utf8');
	const bullets = parseQuestionBullets(content);
	if (bullets.length > 0) {
		return bullets.map(({ priority, prompt }, index) => ({
			number: index + 1,
			priority,
			text: prompt,
		}));
	}
	const headingQuestions = questionsFromHeadings(content);
	const questions = headingQuestions.length > 0 ? headingQuestions : questionsFromLines(content);
	if (questions.length === 0) {
		throw new Error(`Interview questions file has no parsed questions: ${path}`);
	}
	return questions.map((text, index) => ({ number: index + 1, text }));
}

function questionsFromHeadings(content: string): string[] {
	const lines = content.split(/\r?\n/);
	const questions: string[] = [];
	let current: string[] = [];
	for (const line of lines) {
		if (line.startsWith('## ')) {
			if (current.length > 0) questions.push(current.join('\n').trim());
			current = [line];
		} else if (current.length > 0) {
			current.push(line);
		}
	}
	if (current.length > 0) questions.push(current.join('\n').trim());
	return questions.filter((question) => question && isQuestionSection(question));
}

function isQuestionSection(section: string): boolean {
	const title = questionTitle(section).toLowerCase();
	if (title === 'legend' || title === 'summary') return false;
	return /\?\s*(?:\r?\n|$)/.test(section);
}

function questionsFromLines(content: string): string[] {
	return content
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => /\?\s*$/.test(line));
}

function responsesDir(projectDir: string): string {
	return metadataPath(projectDir, 'responses');
}

interface InterviewResponseSnapshot {
	documents: ReadonlyMap<string, Buffer>;
	hadResponsesDir: boolean;
	index: Buffer | undefined;
}

function ignoreMissing(error: unknown): undefined {
	if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
	throw error;
}

export async function snapshotInterviewResponses(
	projectDir: string,
): Promise<InterviewResponseSnapshot> {
	// Keep the original bytes. Legacy category documents can answer multiple questions.
	const dir = responsesDir(projectDir);
	const entries = await readdir(dir, { withFileTypes: true }).catch(ignoreMissing);
	const files = (entries ?? []).filter(
		(entry) =>
			(entry.isFile() || entry.isSymbolicLink()) && RESPONSE_FILE_NAME.test(entry.name),
	);
	const documents = new Map<string, Buffer>();
	for (const { name } of files) {
		const path = join(dir, name);
		const bytes = await readFile(path).catch(ignoreMissing);
		if (bytes !== undefined) documents.set(path, bytes);
	}
	const index = await readFile(metadataPath(projectDir, 'responses.md')).catch(ignoreMissing);
	return { documents, hadResponsesDir: entries !== undefined, index };
}

async function restoreFile(path: string, before: Buffer | undefined): Promise<void> {
	if (before === undefined) {
		await rm(path, { force: true });
		return;
	}
	const current = await readFile(path).catch(ignoreMissing);
	if (current?.equals(before)) return;
	await mkdir(dirname(path), { recursive: true });
	await writeFileAtomic(path, before);
}

export async function rollbackInterviewResponse(
	projectDir: string,
	question: InterviewQuestion,
	responsePath: string,
	before: InterviewResponseSnapshot,
): Promise<void> {
	if (!before.documents.has(responsePath)) await rm(responsePath, { force: true });
	for (const [name, content] of await readResponseDocuments(projectDir)) {
		const path = metadataPath(projectDir, name);
		if (before.documents.has(path)) continue;
		// Agents can use a different name, so check every new document that binds this question.
		const document = new Map([[name, content]]);
		if (bindResponseDocuments([question], document).answered.size > 0) {
			await rm(path, { force: true });
		}
	}
	for (const [path, bytes] of before.documents) await restoreFile(path, bytes);
	await restoreFile(metadataPath(projectDir, 'responses.md'), before.index);
	if (!before.hadResponsesDir) await removeEmptyResponsesDir(projectDir);
}

async function removeEmptyResponsesDir(projectDir: string): Promise<void> {
	try {
		await rmdir(responsesDir(projectDir));
	} catch (err) {
		if (err instanceof Error && 'code' in err && err.code === 'ENOTEMPTY') return;
		ignoreMissing(err);
	}
}

/**
 * Every answer document in `.aidd/responses/`, keyed `responses/responseN.md`.
 * @param projectDir The project.
 * @returns The documents' text by path.
 */
export async function readResponseDocuments(projectDir: string): Promise<Map<string, string>> {
	const dir = responsesDir(projectDir);
	const names = await readdir(dir).catch(() => [] as string[]);
	const documents = new Map<string, string>();
	for (const name of names.filter((entry) => RESPONSE_FILE_NAME.test(entry)).sort()) {
		const content = await readFile(join(dir, name), 'utf8').catch(() => undefined);
		if (content !== undefined) documents.set(`responses/${name}`, content);
	}
	return documents;
}

/**
 * The first question no answer document records. A document's number says nothing: an older
 * questionnaire numbered its categories (interview-answers-bind-by-question-not-filename).
 * @param projectDir The project.
 * @param questions Every question, in questions.md order.
 * @returns The next question to ask, or undefined when every one is answered.
 */
export async function firstUnansweredQuestion(
	projectDir: string,
	questions: InterviewQuestion[],
): Promise<InterviewQuestion | undefined> {
	const { answered } = bindResponseDocuments(questions, await readResponseDocuments(projectDir));
	return questions.find((question) => !answered.has(question.number));
}

/**
 * Where a question's new answer goes: its own `responseN.md` when no document uses that name,
 * else the next free one, so a historical answer is never overwritten.
 * @param projectDir The project.
 * @param question The question being answered.
 * @returns The answer file's absolute path.
 */
export async function nextResponsePath(
	projectDir: string,
	question: InterviewQuestion,
): Promise<string> {
	const taken = new Set(await readdir(responsesDir(projectDir)).catch(() => [] as string[]));
	return join(responsesDir(projectDir), freeResponseFileName(question.number, taken));
}

// A source's text, unless it is blank or an answer document with an empty `## Response`.
function answerText(value: unknown): string | undefined {
	const text = stringValue(value);
	return text === undefined || isEmptyResponseDocument(text) ? undefined : text;
}

/**
 * What the agent answered: the document it wrote, its structured result, or its text. A source
 * that holds only an unfilled answer template is passed over for the next one.
 * @param result The agent run.
 * @param written The document the agent wrote at the answer path, if any.
 * @returns The raw answer, a document or plain Markdown, or undefined when none answers.
 */
export function rawInterviewAnswer(
	result: AgentRunResult,
	written: string | undefined,
): string | undefined {
	const answer =
		answerText(written) ??
		answerText(result.structuredResult?.responseMarkdown) ??
		answerText(result.structuredResult?.interviewResponse);
	if (answer !== undefined) return answer;
	const assistantText = result.events
		.filter((event) => event.type === 'assistant_text')
		.map((event) => event.chunk)
		.join('');
	return answerText(assistantText);
}

/**
 * The answer as the reader expects it: the question's own bullet under `## Question`, whatever the
 * agent copied there, and its answer under `## Response`. An answer with no `## Response` section is
 * kept whole as the response. `recorded` says whether the agent's document already recorded this
 * question, so a caller can report the ones that did not instead of writing them silently.
 * @param question The question answered.
 * @param raw The agent's answer.
 * @returns The canonical document, and whether the agent recorded the question itself.
 */
export function canonicalResponseDocument(
	question: InterviewQuestion,
	raw: string,
): { content: string; recorded: boolean } {
	const key = questionKey(question.text);
	const recorded = recordedQuestions(raw).some(({ prompt }) => questionKey(prompt) === key);
	const response = recordedResponse(raw) ?? raw.trim();
	return { content: renderResponseDocument(question, response), recorded };
}

export async function writeInterviewResponse(responsePath: string, content: string): Promise<void> {
	await mkdir(dirname(responsePath), { recursive: true });
	await writeFile(responsePath, content.endsWith('\n') ? content : `${content}\n`);
}

export async function writeInterviewIndex(
	projectDir: string,
	questions: InterviewQuestion[],
): Promise<void> {
	const { answered, unmatched } = bindResponseDocuments(
		questions,
		await readResponseDocuments(projectDir),
	);
	const metadataDir = metadataPath(projectDir);
	await mkdir(metadataDir, { recursive: true });
	await writeFile(
		join(metadataDir, 'responses.md'),
		renderInterviewIndex(questions, answered, unmatched),
	);
}

export async function exists(path: string): Promise<boolean> {
	try {
		await readFile(path);
		return true;
	} catch {
		return false;
	}
}

export function stringValue(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
