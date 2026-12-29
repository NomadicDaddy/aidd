import type { PipelineSessionRecord } from '../../api/types.ts';

import { sessionBadge } from '../../lib/pipelineSessionOutcome.ts';
import { Badge } from '../ui/badge.tsx';
import { ParkedWorkBadge } from './ParkedWorkBadge.tsx';

/**
 * What a session came to, in words: its outcome once it has one, its status until then. The parked
 * count stays beside every other badge; "Waits for a decision" already says it.
 * @param props.session The session to badge.
 */
export function SessionOutcomeBadge({ session }: { session: PipelineSessionRecord }) {
	const { label, title, tone } = sessionBadge(session);
	return (
		<>
			<Badge title={title} tone={tone}>
				{label}
			</Badge>
			{session.outcome?.kind === 'waits_for_decision' ? null : (
				<ParkedWorkBadge parkedWorkRuns={session.parkedWorkRuns} />
			)}
		</>
	);
}
