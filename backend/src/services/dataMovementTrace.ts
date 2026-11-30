import { scrubSecrets, SECRET_REDACTED } from 'aidd-shared/lib/secretScrubber';
import { AsyncLocalStorage } from 'node:async_hooks';
import { posix } from 'node:path';

export type DataMovementCategory =
	'database' | 'event' | 'file' | 'metadata' | 'request' | 'response';

export interface BackendDataMovementTraceEvent {
	category: DataMovementCategory;
	durationMs?: number;
	operation: string;
	source?: string;
	status?: string;
	summary?: Record<string, unknown>;
	target?: string;
	/**
	 * `route` when the target is an HTTP request's pathname, which the trace keeps whole and only
	 * scrubs. Any other target is a file path, URL or name, shaped by safeTraceTarget.
	 */
	targetKind?: 'route';
	timestamp?: string;
}

interface TraceContext {
	events: BackendDataMovementTraceEvent[];
	startedAt: number;
	traceId: string;
}

const MAX_EVENTS = 32;
const MAX_HEADER_CHARS = 7000;
const MAX_KEYS = 16;
const MAX_STRING_LENGTH = 120;
const SENSITIVE_KEY_PATTERN =
	/(authorization|bearer|cookie|credential|jwt|key|password|private|secret|session|token)/i;

const storage = new AsyncLocalStorage<null | TraceContext>();

export function beginDataMovementTrace(traceId: string): void {
	storage.enterWith({ events: [], startedAt: performance.now(), traceId });
}

export function disableDataMovementTrace(): void {
	storage.enterWith(null);
}

export function currentDataMovementTraceId(): null | string {
	return storage.getStore()?.traceId ?? null;
}

export function recordDataMovement(event: BackendDataMovementTraceEvent): void {
	const context = storage.getStore();
	if (!context) return;
	context.events.push(sanitizeEvent(event));
}

function sanitizeEvent(event: BackendDataMovementTraceEvent): BackendDataMovementTraceEvent {
	const sanitized: BackendDataMovementTraceEvent = {
		category: event.category,
		operation: event.operation,
		timestamp: event.timestamp ?? new Date().toISOString(),
	};
	if (event.durationMs !== undefined) sanitized.durationMs = event.durationMs;
	if (event.source) sanitized.source = safeTraceTarget(event.source);
	if (event.status !== undefined) sanitized.status = event.status;
	if (event.summary) sanitized.summary = sanitizeObject(event.summary);
	if (event.target) {
		sanitized.target =
			event.targetKind === 'route'
				? scrubTraceText(event.target)
				: safeTraceTarget(event.target);
	}
	return sanitized;
}

function sanitizeObject(value: Record<string, unknown>): Record<string, unknown> {
	const result: Record<string, unknown> = {};
	for (const key of Object.keys(value).slice(0, MAX_KEYS)) {
		result[key] = SENSITIVE_KEY_PATTERN.test(key)
			? '[redacted]'
			: summarizeTraceValue(value[key], 1);
	}
	return result;
}

/**
 * scrubSecrets, plus each `/`-separated segment that holds a secret only once percent-decoded:
 * request paths stay encoded, and a rule written for `api_key=…` does not match `api_key%3D…`
 * (Morticia #70706, Roger #70709). The decode is for detection: a segment is replaced only when its
 * decoded form holds a secret, and then everything but the redaction marker is encoded again, so a
 * decoded `/`, `?`, `#` or non-ASCII character can neither become URL syntax for the shaping nor
 * an invalid header byte (Roger #70742). Benign encoded text is left exactly as it was. A secret
 * encoded twice (`%253D`) is decoded once and not found (Morticia #70741).
 * @param value Text bound for the trace header.
 * @returns The text with every secret, raw or encoded, redacted.
 */
function scrubTraceText(value: string): string {
	const scrubbed = scrubSecrets(value);
	if (!scrubbed.includes('%')) return scrubbed;
	return scrubbed
		.split('/')
		.map((segment) => {
			if (!segment.includes('%')) return segment;
			let decoded: string;
			try {
				decoded = decodeURIComponent(segment);
			} catch {
				return segment;
			}
			const clean = scrubSecrets(decoded);
			if (clean === decoded) return segment;
			return clean.split(SECRET_REDACTED).map(encodeURIComponent).join(SECRET_REDACTED);
		})
		.join('/');
}

function summarizeTraceValue(value: unknown, depth = 0): unknown {
	if (value === null || value === undefined) return value;
	if (typeof value === 'boolean' || typeof value === 'number') return value;
	if (typeof value === 'string') {
		const scrubbed = scrubTraceText(value);
		return {
			length: value.length,
			preview:
				scrubbed.length > MAX_STRING_LENGTH
					? `${scrubbed.slice(0, MAX_STRING_LENGTH)}...`
					: scrubbed,
			type: 'string',
		};
	}
	if (depth > 1) return { type: Array.isArray(value) ? 'array' : typeof value };
	if (Array.isArray(value)) {
		return {
			length: value.length,
			type: 'array',
		};
	}
	if (typeof value === 'object') {
		const record = value as Record<string, unknown>;
		const keys = Object.keys(record);
		const result: Record<string, unknown> = {
			keyCount: keys.length,
			keys: keys.slice(0, MAX_KEYS),
			type: 'object',
		};
		for (const idKey of ['id', 'projectId', 'runId', 'recipeId', 'sessionId', 'featureId']) {
			const idValue = record[idKey];
			if (typeof idValue === 'string') result[idKey] = scrubTraceText(idValue);
			else if (typeof idValue === 'number') result[idKey] = idValue;
		}
		return result;
	}
	return { type: typeof value };
}

/**
 * A trace event's source or target, shaped and scrubbed. Scrubbed after the shaping so no branch
 * returns a secret, and before it as well: the URL branch keeps only the pathname, and a rule that
 * needs the host, such as `api.telegram.org/bot<token>`, no longer matches once the host is gone
 * (audit-secret-handling-retention-1792503635-trace-targets-bypass-secret-scrubbing-for-url-path-
 * segments).
 * @param path The source or target as the event recorded it.
 * @returns The value the trace header carries.
 */
export function safeTraceTarget(path: string): string {
	return scrubTraceText(traceTargetShape(scrubTraceText(path)));
}

/**
 * Keeps a path's harmless shape: `.aidd/`-relative, a URL's pathname, or a file's basename. A
 * request route never reaches here: its event says `targetKind: 'route'`.
 * @param path The unshaped path.
 * @returns Its shape.
 */
function traceTargetShape(path: string): string {
	const normalized = path.replaceAll('\\', '/');
	const aiddIndex = normalized.lastIndexOf('/.aidd/');
	if (aiddIndex >= 0) {
		const relative = normalized.slice(aiddIndex + 1);
		return relative.replace(
			/\.aidd\/features\/[^/]+\/feature\.json$/,
			'.aidd/features/<feature>/feature.json',
		);
	}
	if (normalized.includes('://')) {
		try {
			const url = new URL(normalized);
			return url.pathname;
		} catch {
			return '<url>';
		}
	}
	// Any separator, on any host. Testing the host's own `sep` made the shape depend on the OS: on
	// Linux, where it is `/`, every bare request route was cut to its last segment.
	if (normalized.includes('/')) {
		return posix.basename(normalized);
	}
	return normalized;
}

function eventCounts(events: BackendDataMovementTraceEvent[]): Record<string, number> {
	return events.reduce<Record<string, number>>((counts, event) => {
		counts[event.category] = (counts[event.category] ?? 0) + 1;
		return counts;
	}, {});
}

export function dataMovementTraceHeader(): string {
	const context = storage.getStore();
	if (!context) return JSON.stringify({ events: [], traceId: null });
	const events = context.events.slice(0, MAX_EVENTS);
	const payload = {
		counts: eventCounts(context.events),
		durationMs: Math.round(performance.now() - context.startedAt),
		events,
		traceId: context.traceId,
		truncated: context.events.length > MAX_EVENTS,
	};
	const encoded = JSON.stringify(payload);
	if (encoded.length <= MAX_HEADER_CHARS) return encoded;
	return JSON.stringify({
		counts: eventCounts(context.events),
		durationMs: Math.round(performance.now() - context.startedAt),
		traceId: context.traceId,
		truncated: true,
	});
}
