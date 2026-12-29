export class HttpError extends Error {
	readonly status: number;
	constructor(message: string, status: number) {
		super(message);
		this.name = 'HttpError';
		this.status = status;
	}
}

/**
 * A previewed change whose inputs changed or disappeared before its apply. The body carries
 * `code: 'stale_preview'`, so a client re-previews on this refusal and not on a busy checkout.
 */
export class StalePreviewError extends HttpError {
	readonly code = 'stale_preview';
	constructor(message: string) {
		super(message, 409);
		this.name = 'StalePreviewError';
	}
}

/** A launch refused because its project already has an active pipeline session or run. */
export class ProjectBusyError extends HttpError {
	constructor(message: string) {
		super(message, 409);
		this.name = 'ProjectBusyError';
	}
}

/**
 * A launch refused because the record it names can't be built now. The body carries the record as
 * it was named, so the launch form can show the sentence beside the field that holds it.
 */
export class RecordRefusedError extends HttpError {
	readonly code = 'record_refused';
	readonly record: string;
	constructor(message: string, record: string) {
		super(message, 409);
		this.name = 'RecordRefusedError';
		this.record = record;
	}
}

export interface ProviderRestingDetails {
	/** Where a relaunch can go instead: the first substitute not resting, if any. */
	alternative: null | string;
	backend: string;
	code: 'provider_resting';
	reason: string;
	until: string;
}

/**
 * A launch refused because its backend is resting: a person picked it, or no allowed substitute is
 * free. The details travel in the response body, naming the resting backend's own reason and end,
 * so the launch surface can offer a relaunch on the alternative and the "run anyway" retry.
 */
export class ProviderRestingError extends HttpError {
	readonly details: ProviderRestingDetails;
	constructor(message: string, details: ProviderRestingDetails) {
		super(message, 409);
		this.name = 'ProviderRestingError';
		this.details = details;
	}
}
