import { Elysia } from 'elysia';

import {
	beginDataMovementTrace,
	currentDataMovementTraceId,
	dataMovementTraceHeader,
	disableDataMovementTrace,
	recordDataMovement,
} from '../services/dataMovementTrace.ts';

const TRACE_ID_HEADER = 'X-AIDD-Trace-ID';
const TRACE_ENABLED_HEADER = 'X-AIDD-Trace-Enabled';
const TRACE_HEADER = 'X-AIDD-Data-Trace';

function traceIdFromRequest(request: Request): string {
	return request.headers.get(TRACE_ID_HEADER) || `api-${crypto.randomUUID()}`;
}

/**
 * The route as an absolute URL without its query, so the trace shapes it as a URL's pathname
 * whatever the host's path separator.
 * @param url The request's URL.
 * @returns Its origin and pathname.
 */
function routeTarget(url: URL): string {
	return `${url.origin}${url.pathname}`;
}

function traceRequested(request: Request): boolean {
	const value = request.headers.get(TRACE_ENABLED_HEADER);
	return value === '1' || value === 'true';
}

export const dataMovementTracePlugin = new Elysia({ name: 'data-movement-trace' })
	.onRequest(({ request }) => {
		if (!traceRequested(request)) {
			disableDataMovementTrace();
			return;
		}
		beginDataMovementTrace(traceIdFromRequest(request));
		const url = new URL(request.url);
		recordDataMovement({
			category: 'request',
			operation: 'api.request',
			source: request.method,
			summary: {
				route: url.pathname,
			},
			target: routeTarget(url),
		});
	})
	.onAfterHandle({ as: 'global' }, ({ request, response, set }) => {
		if (currentDataMovementTraceId() === null) return;
		const url = new URL(request.url);
		recordDataMovement({
			category: 'response',
			operation: 'api.response',
			source: request.method,
			status: String(set.status ?? 200),
			summary: {
				route: url.pathname,
				value: response,
			},
			target: routeTarget(url),
		});
		set.headers[TRACE_HEADER] = dataMovementTraceHeader();
	})
	.onError({ as: 'global' }, ({ error, request, set }) => {
		if (currentDataMovementTraceId() === null) return;
		const url = new URL(request.url);
		recordDataMovement({
			category: 'response',
			operation: 'api.error',
			source: request.method,
			status: String(set.status ?? 500),
			summary: {
				message: error instanceof Error ? error.message : String(error),
				route: url.pathname,
			},
			target: routeTarget(url),
		});
		set.headers[TRACE_HEADER] = dataMovementTraceHeader();
	});
