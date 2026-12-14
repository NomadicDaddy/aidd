import { parseQuestionBullets } from './question-bullets.ts';

/**
 * The interview's answer files, shared by the CLI interview run and the web panel.
 *
 * Each answer lives in `.aidd/responses/responseN.md` and records, under `## Question`, the
 * questionnaire bullet it answers. A question is answered when some document records it, whatever
 * that document's number: an older questionnaire numbered its categories, so `response2.md` can
 * hold the answers to several of today's bullets, and binding by file name tied answers to the
 * wrong questions (interview-answers-bind-by-question-not-filename). `responses.md` is an index
 * regenerated from the documents. Both writers use these renderers: the panel once kept its
 * answers inline in responses.md, and the next CLI run, which rewrites the index, erased them.
 */

export interface IndexedQuestion {
	number: number;
	/** The questionnaire bullet's priority, recorded with the answer so a reader can match it. */
	priority?: string;
	text: string;
}

/** A question as an answer document records it: a bullet's priority and prompt, or plain text. */
export interface RecordedQuestion {
	priority?: string;
	prompt: string;
}

export const RESPONSE_FILE_NAME = /^response([1-9]\d*)\.md$/;

export function responseFileName(questionNumber: number): string {
	return `response${String(questionNumber)}.md`;
}

/**
 * The file a new answer goes to: the question's own `responseN.md` when no document uses that name,
 * else the next number no document uses, so an older answer (a category file, another question's
 * answer) is never overwritten.
 * @param questionNumber The question's place in questions.md.
 * @param taken File names already in responses/, or claimed by this save.
 * @returns A free file name.
 */
export function freeResponseFileName(questionNumber: number, taken: ReadonlySet<string>): string {
	let number = questionNumber;
	while (taken.has(responseFileName(number))) number += 1;
	return responseFileName(number);
}

/**
 * A question's first line without a `## ` heading marker.
 * @param question The question text or section.
 * @returns Its title, or `Question` when it has none.
 */
export function questionTitle(question: string): string {
	return (
		question
			.split(/\r?\n/)[0]
			?.replace(/^##\s*/, '')
			.trim() || 'Question'
	);
}

function truncateQuestion(question: string): string {
	const text = question
		.replace(/^##\s*/, '')
		.trim()
		.replaceAll('|', '\\|');
	return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

/**
 * How an answer document records its question: the questionnaire's own bullet when the question
 * has a priority, so the panel's reader and the CLI both match it, else the plain text.
 * @param question The question.
 * @returns The `## Question` section's body.
 */
export function recordedQuestionLine(question: IndexedQuestion): string {
	return question.priority ? `- **[${question.priority}]** ${question.text}` : question.text;
}

/**
 * One answer file: a title, the question as recorded, and the answer.
 * @param question The question and its number.
 * @param response The answer's Markdown.
 * @returns The file's complete text.
 */
export function renderResponseDocument(question: IndexedQuestion, response: string): string {
	return [
		`# Question ${String(question.number)}: ${questionTitle(question.text)}`,
		'',
		'## Question',
		'',
		recordedQuestionLine(question),
		'',
		'## Response',
		'',
		// The reader strips a trailing CR from every line, so CRLF is normalized here.
		response.replace(/\r\n?/g, '\n').trim(),
		'',
	].join('\n');
}

function sections(document: string): { question?: string; response?: string } {
	const lines = document.split('\n').map((line) => line.replace(/\r$/, ''));
	const questionAt = lines.findIndex((line) => /^##\s+Question\s*$/i.test(line));
	const responseAt = lines.findIndex(
		(line, index) => index > questionAt && /^##\s+Response\s*$/i.test(line),
	);
	if (questionAt < 0 || responseAt < 0) return {};
	return {
		question: lines
			.slice(questionAt + 1, responseAt)
			.join('\n')
			.trim(),
		response: lines
			.slice(responseAt + 1)
			.join('\n')
			.trim(),
	};
}

/**
 * The questions an answer document records under `## Question`: every bullet there, or the
 * section's plain text when it holds no bullet. None when the document has no such section.
 * @param document The document's Markdown.
 * @returns The recorded questions, in order.
 */
export function recordedQuestions(document: string): RecordedQuestion[] {
	const { question } = sections(document);
	if (!question) return [];
	const bullets = parseQuestionBullets(question);
	if (bullets.length > 0) return bullets.map(({ priority, prompt }) => ({ priority, prompt }));
	return [{ prompt: question }];
}

/**
 * The answer an answer document holds under `## Response`, when it has that section.
 * @param document The document's Markdown.
 * @returns The answer, or undefined.
 */
export function recordedResponse(document: string): string | undefined {
	return sections(document).response || undefined;
}

/**
 * Whether a document has both answer sections but nothing under `## Response`: an unfilled
 * template, which answers nothing. Plain Markdown, with no sections, is not one.
 * @param document The document's Markdown.
 * @returns True for an empty answer document.
 */
export function isEmptyResponseDocument(document: string): boolean {
	return sections(document).response === '';
}

/**
 * The form two question texts are compared in, by the CLI and the panel alike: Unicode
 * compatibility forms folded, arrows, dashes and curly quotes made plain (an agent copying a
 * question often changes those), a leading `Q3:` label dropped (agents drop or add it), whitespace
 * collapsed, case folded.
 * @param text A question's text.
 * @returns Its comparison key.
 */
export function questionKey(text: string): string {
	return text
		.normalize('NFKC')
		.replaceAll('→', '->')
		.replace(/[‐‑‒–—―-]+/g, '-')
		.replace(/[“”]/g, '"')
		.replace(/[‘’]/g, "'")
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^q\d+\s*[:.)]\s*/i, '')
		.toLowerCase();
}

function fileNumber(path: string): number {
	return Number(/response(\d+)\.md$/.exec(path)?.[1] ?? 0);
}

/**
 * Which document answers which question, by the question each document records.
 *
 * A document recording one question is preferred over one recording several (a later answer
 * beats an older category answer), and otherwise the lower file number wins. A document whose
 * recorded questions match none of today's is returned as unmatched, so it is listed and kept.
 * @param questions Every question, in questions.md order.
 * @param documents Answer documents by `responses/responseN.md` path.
 * @returns The answering document per question number, and the unmatched documents.
 */
export function bindResponseDocuments(
	questions: readonly IndexedQuestion[],
	documents: ReadonlyMap<string, string>,
): { answered: Map<number, string>; unmatched: string[] } {
	const index = indexQuestions(questions);
	const recorded = [...documents.entries()]
		.filter(([path]) => RESPONSE_FILE_NAME.test(path.split('/').pop() ?? ''))
		.map(([path, content]) => ({ asked: recordedQuestions(content), path }))
		.sort(
			(a, b) =>
				Number(a.asked.length !== 1) - Number(b.asked.length !== 1) ||
				fileNumber(a.path) - fileNumber(b.path),
		);
	const answered = new Map<number, string>();
	const unmatched: string[] = [];
	for (const { asked, path } of recorded) {
		let matched = false;
		for (const question of asked) {
			const candidates = matchingQuestionNumbers(index, question);
			if (candidates.length > 0) matched = true;
			const open = candidates.find((number) => !answered.has(number));
			if (open !== undefined) answered.set(open, path);
		}
		if (!matched) unmatched.push(path);
	}
	return { answered, unmatched: unmatched.sort((a, b) => fileNumber(a) - fileNumber(b)) };
}

/** Today's questions by folded text, and each one's priority. */
interface QuestionIndex {
	byText: Map<string, number[]>;
	priority: Map<number, string | undefined>;
}

/**
 * Every number per folded text: two bullets can fold alike, and each recorded copy then answers
 * the next one still open, so neither is left Pending for good (Morticia #47492).
 * @param questions Every question, in questions.md order.
 * @returns The index bindResponseDocuments matches against.
 */
function indexQuestions(questions: readonly IndexedQuestion[]): QuestionIndex {
	const index: QuestionIndex = { byText: new Map(), priority: new Map() };
	for (const question of questions) {
		const key = questionKey(question.text);
		index.byText.set(key, [...(index.byText.get(key) ?? []), question.number]);
		index.priority.set(question.number, question.priority);
	}
	return index;
}

/**
 * The question numbers a recorded question can answer. A recorded priority must match too, as the
 * panel requires (Roger #47495); a plain-text recorded question carries none, so its text alone
 * decides.
 * @param index Today's questions.
 * @param question One question a document records.
 * @returns The numbers, in questions.md order.
 */
function matchingQuestionNumbers(
	index: QuestionIndex,
	question: ReturnType<typeof recordedQuestions>[number],
): number[] {
	const priority = question.priority?.trim().toUpperCase();
	return (index.byText.get(questionKey(question.prompt)) ?? []).filter(
		(number) => !priority || index.priority.get(number)?.trim().toUpperCase() === priority,
	);
}

/**
 * The `responses.md` progress table over every question, linking each answered one to the
 * document that answers it, then any document that answers none of today's questions.
 * @param questions Every question, in questions.md order.
 * @param answered The answering document's `responses/...` path per question number.
 * @param unmatched Documents whose recorded question matches no current question.
 * @returns The index file's complete text.
 */
export function renderInterviewIndex(
	questions: readonly IndexedQuestion[],
	answered: ReadonlyMap<number, string>,
	unmatched: readonly string[] = [],
): string {
	const rows = questions.map((question) => {
		const path = answered.get(question.number);
		const name = path?.split('/').pop();
		return `| ${String(question.number)} | ${truncateQuestion(question.text)} | ${
			path ? 'Done' : 'Pending'
		} | ${path ? `[${name}](${path})` : '-'} |`;
	});
	const doneCount = questions.filter((question) => answered.has(question.number)).length;
	const kept =
		unmatched.length === 0
			? []
			: [
					'## Unmatched answers',
					'',
					'These answer a question the questionnaire no longer asks. They are kept as written.',
					'',
					...unmatched.map((path) => `- [${path.split('/').pop()}](${path})`),
					'',
				];
	return [
		'# Interview Responses',
		'',
		'| # | Question | Status | Response |',
		'|---|----------|--------|----------|',
		...rows,
		'',
		`**Progress:** ${String(doneCount)} / ${String(questions.length)} questions answered`,
		'',
		...kept,
	].join('\n');
}
