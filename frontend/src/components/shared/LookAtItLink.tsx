import { Link } from 'react-router';

import type { PipelineSessionRecord } from '../../api/types.ts';

import { touchTargetTextClass } from '../../lib/touchTarget.ts';

/** Leads to the points of a session whose work waits for a person's look; nothing for any other. */
export function LookAtItLink({ session }: { session: PipelineSessionRecord }) {
	if (session.outcome?.kind !== 'ready_for_review') return null;
	return (
		<Link
			aria-label={`Look at it: ${session.recipeName} (${session.projectName})`}
			className={`rounded-sm text-xs font-medium text-accent underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/80 ${touchTargetTextClass}`}
			onClick={(event) => event.stopPropagation()}
			to={`/pipeline-sessions/${session.id}`}>
			Look at it
		</Link>
	);
}
