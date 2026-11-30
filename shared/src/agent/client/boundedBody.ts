import { DEFAULT_MAX_STREAM_CHARS } from './stream.ts';

// Match the streaming response ceiling numerically, measured in bytes before decoding JSON.
const MAX_RESPONSE_BYTES = DEFAULT_MAX_STREAM_CHARS;

/** How much of a provider's error text an error message carries. */
const MAX_ERROR_TEXT_CHARS = 1000;

/**
 * Provider error text cut to the length an error message carries. A body is read whole (up to
 * MAX_RESPONSE_BYTES) so it can be parsed, but only this much goes into the error.
 * @param text - Scrubbed provider text.
 * @returns The text, or its first MAX_ERROR_TEXT_CHARS characters marked as truncated.
 */
export function boundErrorText(text: string): string {
	return text.length > MAX_ERROR_TEXT_CHARS
		? `${text.slice(0, MAX_ERROR_TEXT_CHARS)}…[truncated]`
		: text;
}

export async function readBoundedProviderBody(response: Response): Promise<string> {
	if (!response.body) return '';
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let bytes = 0;
	let text = '';
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) return text + decoder.decode();
			bytes += value.byteLength;
			if (bytes > MAX_RESPONSE_BYTES) {
				throw new Error(`Provider response exceeds ${MAX_RESPONSE_BYTES} bytes`);
			}
			text += decoder.decode(value, { stream: true });
		}
	} finally {
		await reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}
