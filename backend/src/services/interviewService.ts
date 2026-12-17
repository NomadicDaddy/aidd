import {
	freeResponseFileName,
	type IndexedQuestion,
	renderInterviewIndex,
	renderResponseDocument,
	RESPONSE_FILE_NAME,
	responseFileName,
} from 'aidd-shared/interview/response-files';
import { metadataPath } from 'aidd-shared/metadata/paths';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type {
	AnsweredInterviewQuestionDto,
	ProjectInterviewDetailDto,
	ProjectInterviewProgress,
	ProjectInterviewQuestionDto,
} from '../types.ts';
import type { ParsedResponseEntry } from './interview/responsesFile.ts';

import { readTextOrNull } from './fsHelpers.ts';
import { resolveResponsesById } from './interview/bindResponses.ts';
import { parseQuestions } from './interview/questionsFile.ts';
import { parseResponsesFromDisk } from './interview/responsesFile.ts';
import { withMetadataGuard } from './project/metadataGuard.ts';

export async function getProjectInterviewDetail(
	projectDir: string,
): Promise<ProjectInterviewDetailDto> {
	const metadataDir = metadataPath(projectDir);
	const [questionsContent, responsesContent] = await Promise.all([
		readTextOrNull(join(metadataDir, 'questions.md')),
		readTextOrNull(join(metadataDir, 'responses.md')),
	]);
	if (questionsContent === null) {
		return {
			answered: 0,
			answeredQuestions: [],
			hasQuestionsFile: false,
			total: 0,
			unanswered: [],
		};
	}
	const questions = parseQuestions(questionsContent);

	const parsedResponses = await parseResponsesFromDisk(metadataDir, responsesContent ?? '');
	const responsesById = resolveResponsesById(questions, parsedResponses);

	const answeredQuestions: AnsweredInterviewQuestionDto[] = [];
	const unanswered: ProjectInterviewQuestionDto[] = [];

	for (const question of questions) {
		const responseEntry = responsesById.get(question.id);
		if (responseEntry && responseEntry.response.length > 0) {
			answeredQuestions.push({
				id: question.id,
				priority: question.priority,
				prompt: question.prompt,
				response: responseEntry.response,
			});
		} else {
			unanswered.push(question);
		}
	}

	const answered = answeredQuestions.length;
	return {
		answered,
		answeredQuestions,
		hasQuestionsFile: true,
		total: questions.length,
		unanswered,
	};
}

export async function getProjectInterviewProgress(
	projectDir: string,
): Promise<null | ProjectInterviewProgress> {
	const detail = await getProjectInterviewDetail(projectDir);
	if (!detail.hasQuestionsFile) return null;
	return { answered: detail.answered, total: detail.total };
}

/** The question being saved, and the file its previous answer was read from, if any. */
interface SavedAnswer {
	id: string;
	previousFile: string | undefined;
}

interface AnswerFilePlan {
	/** The `responses/...` document answering each question number, for the index. */
	answered: Map<number, string>;
	/** The file the saved answer goes to, written last. */
	savedName: string | undefined;
	writes: { content: string; name: string }[];
}

/**
 * Which answer files a save writes, checked in full before anything is written.
 *
 * Every answer lives in responses/responseN.md, as the CLI keeps it, and responses.md is the index
 * over those files: the CLI rewrites that index from the files, so an answer kept only inline would
 * be erased by its next run. Answers already in a file stay where they are. The saved answer
 * replaces the document its previous answer came from; with no previous document it, like any
 * answer still inline, goes to its question's file when no document uses that name, else to the
 * next free name, so no other document is overwritten. The other answers a replaced document held
 * move to files of their own first, under the same rule, so none is lost.
 * @param indexed Every question with its number, in questions.md order.
 * @param questions The same questions, for their ids.
 * @param responsesById Every bound answer, the saved one included.
 * @param present The file names already in responses/.
 * @param saved The saved question's id and the file its previous answer came from.
 * @returns The answered numbers for the index and the files to write.
 */
function planAnswerFiles(
	indexed: readonly IndexedQuestion[],
	questions: readonly ProjectInterviewQuestionDto[],
	responsesById: ReadonlyMap<string, ParsedResponseEntry>,
	present: ReadonlySet<string>,
	saved: SavedAnswer,
): AnswerFilePlan {
	const plan: AnswerFilePlan = { answered: new Map(), savedName: undefined, writes: [] };
	// The saved answer replaces the document its previous answer came from, whatever that file's
	// number: left in place, the older document would still record this question beside the new one.
	const replaced = saved.previousFile;
	// Names in use: every document present, plus each name claimed. The document this save replaces
	// stays taken, so only the saved answer is written over it.
	const taken = new Set(present);
	for (const [index, q] of questions.entries()) {
		const entry = responsesById.get(q.id);
		const indexedQuestion = indexed[index];
		if (!entry || !indexedQuestion) continue;
		const isSaved = q.id === saved.id;
		const kept = keptFile(entry, replaced, isSaved);
		if (kept !== undefined) {
			plan.answered.set(indexedQuestion.number, kept);
			continue;
		}
		const name = isSaved
			? savedFileName(replaced, indexedQuestion.number, taken)
			: freeResponseFileName(indexedQuestion.number, taken);
		taken.add(name);
		if (isSaved) plan.savedName = name;
		plan.answered.set(indexedQuestion.number, `responses/${name}`);
		plan.writes.push({
			content: renderResponseDocument(indexedQuestion, entry.response),
			name,
		});
	}
	return plan;
}

/**
 * The file an answer keeps. The saved answer never keeps one: it is always written.
 * @param entry The bound answer.
 * @param replaced The document the save overwrites, if any.
 * @param isSaved Whether this is the answer being saved.
 * @returns Its file, or undefined when it has to be written to one.
 */
function keptFile(
	entry: ParsedResponseEntry,
	replaced: string | undefined,
	isSaved: boolean,
): string | undefined {
	if (isSaved) return undefined;
	return staysInItsFile(entry, replaced) ? entry.file : undefined;
}

/**
 * The name the saved answer is written under: the document its previous answer came from, or
 * else the next free name for its question.
 * @param replaced The document the save overwrites, if any.
 * @param number The saved question's number.
 * @param taken The names already in use.
 * @returns The file name.
 */
function savedFileName(replaced: string | undefined, number: number, taken: Set<string>): string {
	if (replaced === undefined) return freeResponseFileName(number, taken);
	return replaced.split('/').pop() ?? responseFileName(number);
}

/**
 * An answer in a file stays there, unless the save replaces that file.
 * @param entry The bound answer.
 * @param replaced The document the save overwrites, if any.
 * @returns Whether the answer is left where it is.
 */
function staysInItsFile(entry: ParsedResponseEntry, replaced: string | undefined): boolean {
	return entry.file !== undefined && entry.file !== replaced;
}

export async function submitProjectInterviewAnswer(
	projectDir: string,
	body: { answer: string; questionId: string },
): Promise<ProjectInterviewDetailDto> {
	await withMetadataGuard(projectDir, () => saveAnswer(metadataPath(projectDir), body));
	return await getProjectInterviewDetail(projectDir);
}

async function saveAnswer(
	metadataDir: string,
	body: { answer: string; questionId: string },
): Promise<void> {
	const questionsContent = await readTextOrNull(join(metadataDir, 'questions.md'));
	if (questionsContent === null) {
		throw new Error('No questions.md found for this project');
	}

	const questions = parseQuestions(questionsContent);
	const question = questions.find((q) => q.id === body.questionId);
	if (!question) {
		throw new Error(`Unknown question id: ${body.questionId}`);
	}
	const trimmedAnswer = body.answer.trim();
	if (trimmedAnswer.length === 0) {
		throw new Error('Answer must not be empty');
	}

	const existing = (await readTextOrNull(join(metadataDir, 'responses.md'))) ?? '';
	const parsedResponses = await parseResponsesFromDisk(metadataDir, existing);
	const responsesById = resolveResponsesById(questions, parsedResponses);
	const previousFile = responsesById.get(question.id)?.file;
	responsesById.set(question.id, {
		priority: question.priority,
		prompt: question.prompt,
		response: trimmedAnswer,
	});

	await writeAnswerFiles(metadataDir, questions, responsesById, {
		id: question.id,
		previousFile,
	});
}

async function writeAnswerFiles(
	metadataDir: string,
	questions: readonly ProjectInterviewQuestionDto[],
	responsesById: ReadonlyMap<string, ParsedResponseEntry>,
	saved: SavedAnswer,
): Promise<void> {
	const responsesDir = join(metadataDir, 'responses');
	const present = new Set(await readdir(responsesDir).catch(() => [] as string[]));
	const indexed: IndexedQuestion[] = questions.map((q, index) => ({
		number: index + 1,
		priority: q.priority,
		text: q.prompt,
	}));
	const { answered, savedName, writes } = planAnswerFiles(
		indexed,
		questions,
		responsesById,
		present,
		saved,
	);
	// The saved answer's file is written last: when it replaces an older document that also held
	// other answers, those are already safe in their own files if a later write fails.
	const ordered = [
		...writes.filter((write) => write.name !== savedName),
		...writes.filter((write) => write.name === savedName),
	];
	await mkdir(responsesDir, { recursive: true });
	for (const { content, name } of ordered) {
		await writeFile(join(responsesDir, name), content, 'utf8');
	}
	// A document that answers none of today's questions is listed, never dropped (the CLI does too).
	const used = new Set(answered.values());
	const unmatched = [...present]
		.filter((name) => RESPONSE_FILE_NAME.test(name) && !used.has(`responses/${name}`))
		.map((name) => `responses/${name}`);
	await writeFile(
		join(metadataDir, 'responses.md'),
		renderInterviewIndex(indexed, answered, unmatched),
		'utf8',
	);
}
