import { useQuery } from '@tanstack/react-query';

import { getPipelineSessionLook, getSessionEvidence } from '../api/pipelineSessions.ts';
import { retryUnlessClientError } from '../api/retry.ts';

// poll-justified: work landed on the command line sends no event, and an answer to "Land it" can be
// lost, so a page that still waits for the landing or for its task reads again.
const WAITING_LOOK_POLL_MS = 60_000;
/** "Land it" comes back by itself soon after the other run has ended. */
const BUSY_LOOK_POLL_MS = 10_000;

/** What there is to look at in an ended session's work; null when it held nothing. */
export function useSessionLook(id: string | undefined, enabled: boolean) {
	return useQuery({
		enabled: enabled && id !== undefined,
		queryFn: () => getPipelineSessionLook(id ?? ''),
		queryKey: ['pipeline-session-look', id],
		refetchInterval: (query) => {
			const look = query.state.data;
			if (!look || (look.landedAt !== null && !look.taskOpen)) return false;
			return look.busy ? BUSY_LOOK_POLL_MS : WAITING_LOOK_POLL_MS;
		},
		refetchIntervalInBackground: false,
		retry: retryUnlessClientError,
	});
}

/** A picture or log of the session's list, for exactly the version it belongs to. */
export function useSessionEvidence(input: {
	enabled?: boolean;
	head: string;
	path: string;
	sessionId: string;
}) {
	const { enabled = true, head, path, sessionId } = input;
	return useQuery({
		enabled,
		queryFn: () => getSessionEvidence(sessionId, path),
		queryKey: ['pipeline-session-evidence', sessionId, head, path],
		retry: retryUnlessClientError,
		staleTime: Infinity,
	});
}
