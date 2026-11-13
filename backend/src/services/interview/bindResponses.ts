import { questionKey } from 'aidd-shared/interview/response-files';

import type { ProjectInterviewQuestionDto } from '../../types.ts';
import type { ParsedResponseEntry } from './responsesFile.ts';

/**
 * Whether a parsed answer records this question: the same prompt (compared as the CLI compares
 * it), and the same priority when the answer records one. A plain-text recorded question carries
 * no priority, so its prompt alone decides.
 * @param entry The parsed answer.
 * @param question A question from questions.md.
 * @returns Whether the answer is this question's.
 */
function recordsQuestion(
	entry: ParsedResponseEntry,
	question: ProjectInterviewQuestionDto,
): boolean {
	if (questionKey(entry.prompt) !== questionKey(question.prompt)) return false;
	return (
		entry.priority === '' ||
		entry.priority.trim().toUpperCase() === question.priority.trim().toUpperCase()
	);
}

/**
 * Bind parsed responses to questions by the question's stable id.
 *
 * responses.md and questions.md are independent index spaces (responses.md only holds answered
 * questions), and an answer file's number is not a question's place either: an older
 * questionnaire numbered its categories, so binding by number tied answers to the wrong questions
 * (interview-answers-bind-by-question-not-filename). Each response goes to the first not-yet-matched
 * question it records, keyed by `question.id`; one that records none is left unbound.
 * @param questions Every question, in questions.md order.
 * @param parsed The parsed answers, in bind order.
 * @returns A map from question id to its matching response entry.
 */
export function resolveResponsesById(
	questions: ProjectInterviewQuestionDto[],
	parsed: ParsedResponseEntry[],
): Map<string, ParsedResponseEntry> {
	const byId = new Map<string, ParsedResponseEntry>();
	const consumed = new Set<string>();
	for (const entry of parsed) {
		const question = questions.find((q) => !consumed.has(q.id) && recordsQuestion(entry, q));
		if (!question) continue;
		consumed.add(question.id);
		byId.set(question.id, entry);
	}
	return byId;
}
