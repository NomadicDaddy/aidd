/** The characters all points of one round may have together. They reach each step's run on its command
 * line, which Windows cuts at 32,767 with everything else that stands there. */
export const SENT_TEXT_LIMIT = 12_000;

/** Whether these texts are too long to send in one round. */
export function tooLongToSend(texts: readonly string[]): boolean {
	return texts.reduce((sum, text) => sum + text.length, 0) > SENT_TEXT_LIMIT;
}
