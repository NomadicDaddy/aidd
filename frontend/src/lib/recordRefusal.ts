import { ApiError } from '../api/client.ts';

/** The server's answer when the record a launch names can't be built now. */
export interface RecordRefusal {
	message: string;
	/** The record as the launch named it. */
	record: string;
}

export function readRecordRefusal(error: unknown): RecordRefusal | undefined {
	if (!(error instanceof ApiError) || error.status !== 409) return undefined;
	if (typeof error.body !== 'object' || error.body === null) return undefined;
	const { code, record } = error.body as Record<string, unknown>;
	if (code !== 'record_refused' || typeof record !== 'string') return undefined;
	return { message: error.message, record };
}
