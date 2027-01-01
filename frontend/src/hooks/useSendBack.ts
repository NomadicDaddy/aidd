import { useMutation, useQueryClient } from '@tanstack/react-query';

import { sendPointsBack } from '../api/pipelineSessions.ts';

/**
 * Sends points back to a new session. Whatever becomes of it, and also when the answer is lost, the
 * page reads again how the work stands: it then leads to the new session if one has started.
 */
export function useSendBack(sessionId: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: sendPointsBack,
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: ['pipeline-session-look', sessionId] }),
				queryClient.invalidateQueries({ queryKey: ['pipeline-session-report', sessionId] }),
				queryClient.invalidateQueries({ queryKey: ['pipeline-sessions'] }),
			]),
	});
}
