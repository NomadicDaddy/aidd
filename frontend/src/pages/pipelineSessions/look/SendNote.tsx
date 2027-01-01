import type { SessionSending } from '../../../api/types.ts';

import { sendRefusal } from '../../../lib/sending.ts';
import { toneText } from '../../../lib/tones.ts';

/** Why the last press sent nothing, or that nobody knows yet. What was typed is always still there. */
export function SendNote({
	failed,
	projectName,
	result,
}: {
	/** The answer never came. */
	failed: boolean;
	projectName: string;
	result: SessionSending | undefined;
}) {
	if (failed)
		return (
			<p className={`mb-2 text-sm ${toneText.amber}`} role="alert">
				<strong>It isn’t clear yet whether your points were sent.</strong> aidd didn’t
				answer. They are still here, and this page moves on by itself if the run has
				started. You can also send them again: only one run ever gets them.
			</p>
		);
	const why = result && sendRefusal(result, projectName);
	if (why === undefined) return null;
	return (
		<p className={`mb-2 text-sm ${toneText.red}`} role="alert">
			<strong>Couldn’t send your points. They are still here.</strong> {why}
		</p>
	);
}
