import type { QueryClient } from '@tanstack/react-query';

import { traceDataMovement } from '../../lib/dataMovementTrace.ts';

/**
 * Reads every source of the Dashboard again.
 * @param queryClient The page's query client.
 * @returns True when all of them answered.
 */
export async function refreshDashboard(queryClient: QueryClient): Promise<boolean> {
	traceDataMovement({
		category: 'event',
		layer: 'ui',
		operation: 'dashboard.refresh',
		source: 'DashboardPage',
		summary: {
			queries: [
				'projects.dashboard-summary',
				'runs',
				'pipeline-sessions',
				'director.fleet',
				'suggestions',
				'director-cycles',
			],
		},
	});
	const results = await Promise.allSettled([
		queryClient.refetchQueries({ queryKey: ['projects'] }, { throwOnError: true }),
		queryClient.refetchQueries({ queryKey: ['runs'] }, { throwOnError: true }),
		queryClient.refetchQueries({ queryKey: ['pipeline-sessions'] }, { throwOnError: true }),
		queryClient.refetchQueries({ queryKey: ['director', 'fleet'] }, { throwOnError: true }),
		queryClient.refetchQueries({ queryKey: ['suggestions'] }, { throwOnError: true }),
		queryClient.refetchQueries({ queryKey: ['director-cycles'] }, { throwOnError: true }),
	]);
	return results.every((result) => result.status === 'fulfilled');
}
