/** A pipeline session's id: when it was created, and eight hex digits to tell two apart. */
const SESSION_ID = /^pipe_\d{1,16}_[0-9a-f]{8}$/u;

/**
 * A new pipeline session id. It also names the session's folder under
 * `.aidd/runtime/pipeline-sessions/`.
 */
export function createPipelineSessionId(): string {
	return `pipe_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
}

/** Whether a value handed over from another process is shaped like a pipeline session id. */
export function isPipelineSessionId(value: unknown): value is string {
	return typeof value === 'string' && SESSION_ID.test(value);
}
