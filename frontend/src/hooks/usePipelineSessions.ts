import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
	getPipelineSessionReport,
	listPipelineSessions,
	listWaitingPipelineSessions,
	type PipelineSessionsPage,
	stopPipelineSession,
} from '../api/pipelineSessions.ts';
import { retryUnlessClientError } from '../api/retry.ts';
import { isSessionActive } from '../lib/pipelineSessionStatus.ts';

// poll-justified: the session REPORT key, ['pipeline-session-report', id], is outside the
// ['pipeline-sessions'] prefix the WebSocket invalidation covers, so this poll is its live signal.
const ACTIVE_SESSION_POLL_MS = 3000;

// poll-justified: a question can be answered in another window, and the reply to "Send answer" can be
// lost, so a page that still asks reads again.
const OPEN_QUESTION_POLL_MS = 10_000;

export function usePipelineSessionReport(id: string | undefined) {
	return useQuery({
		enabled: id !== undefined && id.length > 0,
		queryFn: () => getPipelineSessionReport(id ?? ''),
		queryKey: ['pipeline-session-report', id],
		refetchInterval: (query) => {
			const report = query.state.data;
			if (report === undefined) return false;
			if (isSessionActive(report.session.status)) return ACTIVE_SESSION_POLL_MS;
			return report.asked?.question ? OPEN_QUESTION_POLL_MS : false;
		},
		refetchIntervalInBackground: false,
		retry: retryUnlessClientError,
	});
}

// A landing or a decision on the command line sends no event, so the list is read again while
// something waits.
const WAITING_SESSIONS_POLL_MS = 60_000;

/** Every session that waits for somebody, beside the paged list of all of them. */
export function useWaitingPipelineSessions() {
	return useQuery({
		queryFn: listWaitingPipelineSessions,
		queryKey: ['pipeline-sessions', 'waiting'],
		refetchInterval: (query) =>
			(query.state.data?.length ?? 0) > 0 ? WAITING_SESSIONS_POLL_MS : false,
		refetchIntervalInBackground: false,
	});
}

export function usePipelineSessions() {
	const queryClient = useQueryClient();
	const refresh = () => queryClient.invalidateQueries({ queryKey: ['pipeline-sessions'] });
	return {
		sessions: useInfiniteQuery<
			PipelineSessionsPage,
			Error,
			{ pageParams: (string | undefined)[]; pages: PipelineSessionsPage[] },
			[string],
			string | undefined
		>({
			getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
			initialPageParam: undefined,
			queryFn: ({ pageParam }) =>
				listPipelineSessions(pageParam ? { cursor: pageParam } : {}),
			queryKey: ['pipeline-sessions'],
		}),
		stopSession: useMutation({ mutationFn: stopPipelineSession, onSuccess: refresh }),
	};
}
