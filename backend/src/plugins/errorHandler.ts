import { Elysia } from 'elysia';

import { webLogger } from '../logger.ts';
import {
	HttpError,
	ProviderRestingError,
	RecordRefusedError,
	StalePreviewError,
} from '../services/errors.ts';

/**
 * The body for a refusal the app raised. A coded refusal carries its code beside the message, so a
 * client can tell it from another refusal with the same status.
 * @param error The refusal.
 * @returns The response body.
 */
function httpErrorBody(error: HttpError): Record<string, unknown> {
	if (error instanceof ProviderRestingError) return { ...error.details, error: error.message };
	if (error instanceof RecordRefusedError)
		return { code: error.code, error: error.message, record: error.record };
	if (error instanceof StalePreviewError) return { code: error.code, error: error.message };
	return { error: error.message };
}

export const errorHandlerPlugin = new Elysia({ name: 'error-handler' }).onError(
	{ as: 'global' },
	({ code, error, set }) => {
		if (error instanceof HttpError) {
			set.status = error.status;
			return httpErrorBody(error);
		}
		if (code === 'VALIDATION') {
			set.status = 400;
			return { error: 'Request validation failed' };
		}
		if (code === 'PARSE') {
			set.status = 400;
			return { error: 'Request body must be valid JSON' };
		}
		if (code === 'NOT_FOUND') {
			set.status = 404;
			return { error: 'Not found' };
		}
		webLogger.error({ err: error }, 'unhandled web error');
		set.status = 500;
		const message = error instanceof Error ? error.message : String(error);
		return { error: message };
	},
);
