// What the page and the server both hold to when a person's words are sent. No code beside it, so that
// the browser's build can take it.

/** The point that answers what a run asked. */
export const QUESTION_POINT = 'question';

/** Whether a point is such an answer, also one an earlier round was sent. */
export function isAnswerPoint(point: string): boolean {
	return point.split(':')[0] === QUESTION_POINT;
}

/** The characters all points of one round may have together. They reach each step's run on its command
 * line, which Windows cuts at 32,767 with everything else that stands there. */
export const SENT_TEXT_LIMIT = 12_000;

/** Whether these texts are too long to send in one round. */
export function tooLongToSend(texts: readonly string[]): boolean {
	return texts.reduce((sum, text) => sum + text.length, 0) > SENT_TEXT_LIMIT;
}
