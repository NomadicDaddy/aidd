import { ApiError } from '../../api/client.ts';

export type ProjectDetailState = 'loading' | 'ready' | 'unavailable';

/**
 * Which Project Detail state to render. A 404 is unavailable even with cached data, as before. Any
 * other error is unavailable only once settled with nothing cached, so a failed initial load never
 * reads "Loading project" for good, while Retry's refetch reads as loading again.
 */
export function projectDetailState(query: {
	data: unknown;
	error: unknown;
	isFetching: boolean;
}): ProjectDetailState {
	if (query.error instanceof ApiError && query.error.status === 404) return 'unavailable';
	if (query.data !== undefined) return 'ready';
	if (query.error && !query.isFetching) return 'unavailable';
	return 'loading';
}
