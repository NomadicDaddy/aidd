import { describe, expect, test } from 'bun:test';

import { ApiError } from '../../frontend/src/api/client.ts';
import { projectDetailState } from '../../frontend/src/pages/projects/projectDetailState.ts';

// audit-frontend-1793586741-project-detail-remains-in-its-loading-state-after-an-initial-request-fails:
// a settled non-404 failure with no cached project used to render "Loading project" forever.
const project = { id: 'aidd' };

describe('Project Detail initial-load states', () => {
	test('a settled network or 500 failure with nothing cached is unavailable, never loading', () => {
		expect(
			projectDetailState({
				data: undefined,
				error: new TypeError('Failed to fetch'),
				isFetching: false,
			}),
		).toBe('unavailable');
		expect(
			projectDetailState({
				data: undefined,
				error: new ApiError('boom', 500),
				isFetching: false,
			}),
		).toBe('unavailable');
	});

	test('Retry reads as loading while it refetches, then ready once it succeeds', () => {
		expect(
			projectDetailState({
				data: undefined,
				error: new ApiError('boom', 500),
				isFetching: true,
			}),
		).toBe('loading');
		expect(projectDetailState({ data: project, error: null, isFetching: false })).toBe('ready');
	});

	test('a 404 stays unavailable, as the not-found message', () => {
		expect(
			projectDetailState({
				data: undefined,
				error: new ApiError('Not found', 404),
				isFetching: false,
			}),
		).toBe('unavailable');
		expect(
			projectDetailState({
				data: project,
				error: new ApiError('Not found', 404),
				isFetching: false,
			}),
		).toBe('unavailable');
	});

	test('the first request in flight is loading, and a cached project with a failed refetch stays ready', () => {
		expect(projectDetailState({ data: undefined, error: null, isFetching: true })).toBe(
			'loading',
		);
		expect(
			projectDetailState({
				data: project,
				error: new ApiError('boom', 500),
				isFetching: false,
			}),
		).toBe('ready');
	});
});
