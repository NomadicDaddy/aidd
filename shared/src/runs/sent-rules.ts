// What the page and the server both hold to when a person's words are sent. Nothing here needs a library,
// so that the browser's build can take it.

import type { SentPoint } from './sent-points.ts';

/** The point that answers what a run asked. */
export const QUESTION_POINT = 'question';

/** Whether a point is such an answer, also one an earlier round was sent. */
export function isAnswerPoint(point: string): boolean {
	return point.split(':')[0] === QUESTION_POINT;
}

// Quoted line by line, so none of a person's words reads as a heading of the prompt.
function pointLines({ id, point, text, title }: SentPoint): string[] {
	const quoted = text.split(/\r?\n/).map((line) => `  > ${line}`);
	const place = isAnswerPoint(point) ? 'answers the question' : 'at';
	return [`- \`${id}\` ${place} "${title}":`, ...quoted];
}

/** The points as a prompt shows them, each with its id. */
export function describePoints(points: readonly SentPoint[]): string {
	return points.flatMap(pointLines).join('\n');
}

/** The characters one round's points may have in a prompt, titles and line marks included. They reach
 * each step's run on its command line, which Windows cuts at 32,767; the step that repairs what the
 * review found gets up to 12,000 characters of that review beside them. */
export const SENT_TEXT_LIMIT = 10_000;

/** With an answer, the points that a stopped round was working on go along. This is what they leave
 * room for, so that a full round can still ask and be answered. */
export const ANSWER_TEXT_LIMIT = 14_000;

// On a Windows command line, a quote mark takes a backslash before it, and a backslash may be doubled.
function commandLineLength(text: string): number {
	return text.length + (text.match(/["\\]/g)?.length ?? 0);
}

/** Whether these points are too long to send in one round. */
export function tooLongToSend(points: readonly Omit<SentPoint, 'id'>[]): boolean {
	const limit = points.some(({ point }) => point === QUESTION_POINT)
		? ANSWER_TEXT_LIMIT
		: SENT_TEXT_LIMIT;
	const told = points.map((point, index) => ({ ...point, id: String(index + 1) }));
	return commandLineLength(describePoints(told)) > limit;
}

/** What a stopped round was told and the next one still has to know: all but an earlier answer to the
 * same question. */
export function stillTold<T extends Pick<SentPoint, 'point' | 'title'>>(
	points: readonly T[],
	question: string,
): T[] {
	return points.filter(({ point, title }) => !isAnswerPoint(point) || title !== question);
}
