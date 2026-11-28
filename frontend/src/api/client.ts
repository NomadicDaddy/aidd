import {
	createTraceId,
	isTraceEnabled,
	parseBackendTraceHeader,
	summarizeBody,
	traceDataMovement,
} from '../lib/dataMovementTrace.ts';
import { currentAuthToken, reportUnauthorized } from '../stores/authTokenStore.ts';

export class ApiError extends Error {
	/** The parsed error response, for errors that carry structured details beyond `error`. */
	readonly body: unknown;
	readonly status: number;

	constructor(message: string, status: number, body: unknown = null) {
		super(message);
		this.name = 'ApiError';
		this.status = status;
		this.body = body;
	}
}

export function parseResponseJson(text: string): unknown {
	if (text.length === 0) {
		return null;
	}
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return undefined;
	}
}

interface ApiTraceContext {
	method: string;
	path: string;
	startedAt: number;
	traceId: string;
}

type ApiHeadersInit = ConstructorParameters<typeof Headers>[0];

function traceHeaders(traceId: string): Record<string, string> {
	if (!isTraceEnabled()) return {};
	return {
		'X-AIDD-Trace-Enabled': '1',
		'X-AIDD-Trace-ID': traceId,
	};
}

function authHeaders(): Record<string, string> {
	const token = currentAuthToken();
	return token ? { Authorization: `Bearer ${token}` } : {};
}

function headerRecord(initHeaders: ApiHeadersInit): Record<string, string> {
	const headers = new Headers(initHeaders);
	return Object.fromEntries(headers.entries());
}

function traceBackendHeader(response: Response, trace: ApiTraceContext): void {
	const backendTrace = parseBackendTraceHeader(response.headers.get('X-AIDD-Data-Trace'));
	if (!backendTrace) return;
	const durationMs =
		typeof backendTrace.durationMs === 'number' && Number.isFinite(backendTrace.durationMs)
			? backendTrace.durationMs
			: undefined;
	const event: Parameters<typeof traceDataMovement>[0] = {
		category: 'metadata',
		layer: 'backend',
		operation: 'request.summary',
		source: trace.method,
		status: response.ok ? 'success' : 'error',
		summary: backendTrace,
		target: trace.path,
		traceId: trace.traceId,
	};
	if (durationMs !== undefined) event.durationMs = durationMs;
	traceDataMovement(event);
}

/**
 * Records the response and returns its duration. `body` is a summary of the parsed body, or
 * undefined to keep the trace to metadata (status and size), as a plain-text read does.
 */
function traceResponse(
	response: Response,
	trace: ApiTraceContext,
	bytes: number,
	body: unknown,
): number {
	const durationMs = Math.round(performance.now() - trace.startedAt);
	const summary: Record<string, unknown> = {
		bytes,
		ok: response.ok,
		statusText: response.statusText,
	};
	if (body !== undefined) summary.body = body;
	traceDataMovement({
		category: 'response',
		durationMs,
		layer: 'api',
		operation: 'api.response',
		source: trace.method,
		status: String(response.status),
		summary,
		target: trace.path,
		traceId: trace.traceId,
	});
	traceBackendHeader(response, trace);
	return durationMs;
}

/**
 * The one failure path for every API read: the backend's `{ error }` message, the access-token
 * prompt on a 401, and an ApiError carrying the status and the parsed body.
 */
function failResponse(
	response: Response,
	trace: ApiTraceContext,
	parsed: unknown,
	durationMs: number,
): never {
	const message =
		typeof parsed === 'object' && parsed !== null && 'error' in parsed
			? String(parsed.error)
			: response.statusText || `Request failed with status ${response.status}`;
	if (response.status === 401) reportUnauthorized();
	traceDataMovement({
		category: 'response',
		durationMs,
		layer: 'api',
		operation: 'api.error',
		source: trace.method,
		status: String(response.status),
		summary: { message },
		target: trace.path,
		traceId: trace.traceId,
	});
	throw new ApiError(message, response.status, parsed ?? null);
}

async function readText(response: Response, trace: ApiTraceContext): Promise<string> {
	const text = await response.text();
	if (!response.ok) {
		const parsed = parseResponseJson(text);
		failResponse(
			response,
			trace,
			parsed,
			traceResponse(response, trace, text.length, summarizeBody(parsed)),
		);
	}
	traceResponse(response, trace, text.length, undefined);
	return text;
}

async function readJson<T>(response: Response, trace: ApiTraceContext): Promise<T> {
	const text = await response.text();
	const parsed = parseResponseJson(text);
	const durationMs = traceResponse(response, trace, text.length, summarizeBody(parsed));
	if (!response.ok) failResponse(response, trace, parsed, durationMs);
	if (parsed === undefined) {
		traceDataMovement({
			category: 'response',
			durationMs,
			layer: 'api',
			operation: 'api.error',
			source: trace.method,
			status: String(response.status),
			summary: { message: 'Invalid JSON response' },
			target: trace.path,
			traceId: trace.traceId,
		});
		throw new ApiError('Invalid JSON response', response.status);
	}
	return parsed as T;
}

/** One authenticated GET: the stored access token and trace headers, never a token in the URL. */
async function sendGet(
	path: string,
	signal: AbortSignal | undefined,
): Promise<{ response: Response; trace: ApiTraceContext }> {
	const traceId = createTraceId('api');
	const startedAt = performance.now();
	traceDataMovement({
		category: 'request',
		layer: 'api',
		operation: 'api.request',
		source: 'GET',
		summary: { headers: { 'x-aidd-trace-id': traceId } },
		target: path,
		traceId,
	});
	const init: RequestInit = {
		headers: {
			...authHeaders(),
			...traceHeaders(traceId),
		},
	};
	if (signal !== undefined) init.signal = signal;
	return {
		response: await fetch(path, init),
		trace: { method: 'GET', path, startedAt, traceId },
	};
}

export async function apiGet<T>(
	path: string,
	options: { signal?: AbortSignal | undefined } = {},
): Promise<T> {
	const { response, trace } = await sendGet(path, options.signal);
	return await readJson<T>(response, trace);
}

/**
 * An authenticated GET of a plain-text resource, such as a log: the body is returned as written,
 * and a failure takes the same path as apiGet's.
 */
export async function apiGetText(
	path: string,
	options: { signal?: AbortSignal | undefined } = {},
): Promise<string> {
	const { response, trace } = await sendGet(path, options.signal);
	return await readText(response, trace);
}

export async function apiSend<T>(
	path: string,
	method: 'DELETE' | 'PATCH' | 'POST' | 'PUT',
	body?: unknown,
): Promise<T> {
	const traceId = createTraceId('api');
	const startedAt = performance.now();
	const init: RequestInit = { method };
	if (body !== undefined) {
		init.body = JSON.stringify(body);
		init.headers = { 'content-type': 'application/json' };
	}
	init.headers = {
		...authHeaders(),
		...headerRecord(init.headers),
		...traceHeaders(traceId),
	};
	traceDataMovement({
		category: 'request',
		layer: 'api',
		operation: 'api.request',
		source: method,
		summary: {
			body: body === undefined ? undefined : summarizeBody(body),
			headers: { 'x-aidd-trace-id': traceId },
		},
		target: path,
		traceId,
	});
	return await readJson<T>(await fetch(path, init), { method, path, startedAt, traceId });
}

export type AuthProbeResult = 'authorized' | 'unauthorized' | 'unreachable';

/**
 * Probes a guarded endpoint to classify the current access token. `apiGet` already
 * opens the token prompt on a 401, so callers inherit that side effect for free; the
 * returned value lets them distinguish a rejected token from an unreachable server.
 */
export async function probeAuth(): Promise<AuthProbeResult> {
	try {
		await apiGet('/api/v1/health');
		return 'authorized';
	} catch (error) {
		if (error instanceof ApiError && error.status === 401) return 'unauthorized';
		return 'unreachable';
	}
}
