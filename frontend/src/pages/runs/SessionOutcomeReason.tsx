import type { PipelineSessionRecord } from '../../api/types.ts';

import { LookAtItLink } from '../../components/shared/LookAtItLink.tsx';
import { sessionExplanation } from '../../lib/pipelineSessionOutcome.ts';
import { FailureReason } from './FailureReason.tsx';

/** The sentence under a session row's badge: what its outcome is about, at most two lines of it. */
export function SessionOutcomeReason({ session }: { session: PipelineSessionRecord }) {
	const explanation = sessionExplanation(session);
	if (explanation === null) return null;
	return (
		<>
			{explanation.failure ? (
				<FailureReason message={explanation.text} />
			) : (
				<p
					className="mt-1 line-clamp-2 text-xs break-words text-muted-foreground"
					title={explanation.text}>
					{explanation.text}
				</p>
			)}
			<LookAtItLink session={session} />
		</>
	);
}
