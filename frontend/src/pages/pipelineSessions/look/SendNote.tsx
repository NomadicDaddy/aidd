import type { SessionSending } from '../../../api/types.ts';

import { sendRefusal } from '../../../lib/sending.ts';
import { toneText } from '../../../lib/tones.ts';

/** Why the last press sent nothing, or that nobody knows yet. What was typed is always still there. */
export function SendNote({
	failed,
	projectName,
	question,
	result,
}: {
	/** The answer never came. */
	failed: boolean;
	projectName: string;
	/** What was sent is the answer to a question. */
	question: boolean;
	result: SessionSending | undefined;
}) {
	const what = question ? 'your answer was' : 'your points were';
	if (failed)
		return (
			<p className={`mb-2 text-sm ${toneText.amber}`} role="alert">
				<strong>It isn’t clear yet whether {what} sent.</strong> aidd didn’t answer. Nothing
				you wrote is lost, and this page moves on by itself if the run has started. You can
				also send it again: only one run ever gets it.
			</p>
		);
	const why = result && sendRefusal(result, projectName);
	if (why === undefined) return null;
	return (
		<p className={`mb-2 text-sm ${toneText.red}`} role="alert">
			<strong>
				{question
					? 'Couldn’t send your answer. It is still here.'
					: 'Couldn’t send your points. They are still here.'}
			</strong>{' '}
			{why}
		</p>
	);
}
