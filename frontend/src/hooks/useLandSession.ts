import { useMutation, useQueryClient } from '@tanstack/react-query';

import { landPipelineSession } from '../api/pipelineSessions.ts';

/**
 * Lands a session's work, or closes the task of work that has landed. Whatever becomes of it, and
 * also when the answer is lost, the page reads again how the work stands before it is done.
 */
export function useLandSession(sessionId: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: landPipelineSession,
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: ['pipeline-session-look', sessionId] }),
				queryClient.invalidateQueries({ queryKey: ['pipeline-session-report', sessionId] }),
				queryClient.invalidateQueries({ queryKey: ['pipeline-sessions'] }),
			]),
	});
}
