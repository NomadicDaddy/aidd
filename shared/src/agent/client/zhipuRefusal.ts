import { boundErrorText } from './boundedBody.ts';

/**
 * Z.ai answers some refusals with HTTP 429, the status it also uses for rate limits
 * (https://docs.z.ai/api-reference/api-code): no balance or resource package (1113), Coding Plan
 * expired (1309), model not in the plan (1311), enterprise package expired (1314) and a key limited
 * to another package (1315). Waiting clears none of them, so a native run ends on one instead of
 * backing off. The 5-hour (1308) and weekly (1310) limits stay rate limits.
 */
const REFUSAL_CODES: ReadonlySet<string> = new Set(['1113', '1309', '1311', '1314', '1315']);

/** The prefix every refusal message starts with, which the run's transient-error check skips. */
export const ZHIPU_REFUSAL_PREFIX = 'zhipu refused the request';

interface ZhipuRefusal {
	code: string;
	message: string;
}

/**
 * The refusal a Zhipu HTTP 429 body names, read from its parsed `error.code` field, never from a
 * substring elsewhere in the text. The whole body is parsed, and only Z.ai's message is cut to the
 * length every provider error carries (Roger #76260).
 * @param body - The complete response body as received, so that removing a secret can't change the
 *   code.
 * @param scrub - Removes secrets from Z.ai's message, before it is cut.
 * @returns The code and Z.ai's bounded message, or undefined when the body is not a refusal.
 */
export function zhipuRefusal(
	body: string,
	scrub: (text: string) => string,
): undefined | ZhipuRefusal {
	const error = errorObject(body);
	if (error === undefined) return undefined;
	const code = typeof error.code === 'number' ? String(error.code) : error.code;
	if (typeof code !== 'string' || !REFUSAL_CODES.has(code)) return undefined;
	return {
		code,
		message: boundErrorText(typeof error.message === 'string' ? scrub(error.message) : ''),
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

/** The body's `error` object, or undefined when the body isn't JSON or has none. */
function errorObject(body: string): Record<string, unknown> | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		return undefined;
	}
	const error = isRecord(parsed) ? parsed.error : undefined;
	return isRecord(error) ? error : undefined;
}

/** A Zhipu refusal sent as HTTP 429. It ends the run as a provider error, not a rate limit. */
export class ProviderRefusalError extends Error {
	readonly code: string;

	constructor(refusal: ZhipuRefusal) {
		super(`${ZHIPU_REFUSAL_PREFIX} (code ${refusal.code}): ${refusal.message}`);
		this.name = 'ProviderRefusalError';
		this.code = refusal.code;
	}
}
