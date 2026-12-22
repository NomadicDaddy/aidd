import { describe, expect, test } from 'bun:test';
import { runAgentLoop } from 'aidd-shared/agent/loop';
import {
	OpenAICompatibleAgentClient,
	ProviderRateLimitError,
	ProviderRefusalError,
} from 'aidd-shared/agent/client';
import { zhipuRefusal } from 'aidd-shared/agent/client/zhipuRefusal';
import type { AgentEvent, PromptInput } from 'aidd-shared/backends/types';
import { disableAiCallLog } from 'aidd-shared/lib/aiCallLog';
import { scrubSecrets } from 'aidd-shared/lib/secretScrubber';
import { exitCodeFromEvents, orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import type { IterationDetails } from '../../cli/src/orchestrator/details.ts';

import { determineRunContinuation } from '../../cli/src/orchestrator/run/continuation.ts';

disableAiCallLog();

// zhipu-refusals-on-http-429-end-the-run (Morticia #76123): Z.ai sends refusals that no wait
// clears as HTTP 429 (https://docs.z.ai/api-reference/api-code), and aidd retried every one as a
// rate limit. These pin that a refusal ends the run, and that 1308, 1310, a 429 with no code and
// another provider's 429 stay rate limits.
const body = (code: number | string, message: string) =>
	JSON.stringify({ error: { code, message } });

const refusals: [string, string][] = [
	['1113', 'Insufficient balance or no resource package. Please recharge.'],
	['1309', 'Your GLM Coding Plan package has expired and is temporarily unavailable.'],
	['1311', 'The current subscription plan does not yet include access to this model.'],
	['1314', 'Your enterprise package has expired.'],
	['1315', 'This API Key is limited to enterprise coding package scenarios.'],
];

function client(provider: 'xai' | 'zhipu', responseBody: string): OpenAICompatibleAgentClient {
	return new OpenAICompatibleAgentClient({
		apiKey: 'synthetic',
		baseUrl: 'https://provider.example/v1',
		fetch: async () =>
			new Response(responseBody, {
				headers: { 'content-type': 'application/json' },
				status: 429,
			}),
		model: 'm',
		provider,
		stream: false,
	});
}

const request = { cwd: 'D:/applications/demo', prompt: 'hi' };

const input: PromptInput = {
	cwd: 'D:/applications/demo',
	model: 'test-model',
	reasoningEffort: 'low',
	text: 'Implement the selected feature.',
	thinking: true,
	thinkingLevel: 'medium',
};

async function collect(stream: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
	const events: AgentEvent[] = [];
	for await (const event of stream) events.push(event);
	return events;
}

describe('a Zhipu refusal is read from the parsed error code', () => {
	test.each(refusals)('code %s is a refusal, with its message', (code, message) => {
		expect(zhipuRefusal(body(code, message), scrubSecrets)).toEqual({ code, message });
	});

	test('a numeric code reads the same as a string one', () => {
		expect(zhipuRefusal(body(1113, 'Insufficient balance'), scrubSecrets)?.code).toBe('1113');
	});

	// Roger #76260: the whole body is parsed, but only 1,000 characters of Z.ai's message, the
	// length every provider error carries, go into the error.
	test('a long message keeps its code and is cut to the error length', () => {
		const refusal = zhipuRefusal(
			body('1113', `Insufficient balance. ${'x'.repeat(30_000)}`),
			scrubSecrets,
		);
		expect(refusal?.code).toBe('1113');
		expect(refusal?.message.startsWith('Insufficient balance. ')).toBe(true);
		expect(refusal?.message.endsWith('…[truncated]')).toBe(true);
		expect(refusal?.message.length).toBe(1000 + '…[truncated]'.length);
	});

	test.each([
		['the 5-hour limit', body('1308', 'Usage limit reached for 5 hour.')],
		['the weekly limit', body('1310', 'Weekly/Monthly Limit Exhausted.')],
		['a 429 with no code', JSON.stringify({ error: { message: 'Too many requests' } })],
		['a refusal code only in the message text', body('1302', 'see code 1113')],
		['a code outside the error object', JSON.stringify({ code: '1113' })],
		['a body that is not JSON', 'Insufficient balance (1113)'],
	])('%s is not a refusal', (_name, text) => {
		expect(zhipuRefusal(text, scrubSecrets)).toBeUndefined();
	});
});

describe('the native client throws a refusal instead of a rate limit', () => {
	test.each(refusals)('zhipu code %s throws ProviderRefusalError', async (code, message) => {
		const error = await client('zhipu', body(code, message))
			.complete(request, new AbortController().signal)
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(ProviderRefusalError);
		expect((error as Error).message).toBe(
			`zhipu refused the request (code ${code}): ${message}`,
		);
	});

	test('a refusal with a long message stays a bounded ProviderRefusalError', async () => {
		const error = await client('zhipu', body('1315', `Key limited. ${'y'.repeat(50_000)}`))
			.complete(request, new AbortController().signal)
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(ProviderRefusalError);
		expect((error as ProviderRefusalError).code).toBe('1315');
		const prefix = 'zhipu refused the request (code 1315): ';
		expect((error as Error).message.startsWith(`${prefix}Key limited. `)).toBe(true);
		expect((error as Error).message.length).toBe(prefix.length + 1000 + '…[truncated]'.length);
	});

	test.each([
		['zhipu 1308', 'zhipu' as const, body('1308', 'Usage limit reached for 5 hour.')],
		['zhipu 1310', 'zhipu' as const, body('1310', 'Weekly/Monthly Limit Exhausted.')],
		['zhipu with no code', 'zhipu' as const, JSON.stringify({ error: { message: 'busy' } })],
		['another provider, even with 1113', 'xai' as const, body('1113', 'Insufficient balance')],
	])('%s stays a rate limit', async (_name, provider, text) => {
		const error = await client(provider, text)
			.complete(request, new AbortController().signal)
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(ProviderRateLimitError);
		expect((error as Error).message).toContain('HTTP 429');
	});
});

describe('a refusal ends the run as a provider error', () => {
	test('the loop emits a provider error with no rate_limit event', async () => {
		const events = await collect(
			runAgentLoop(input, { client: client('zhipu', body('1113', 'Insufficient balance')) }),
		);
		expect(events.some((event) => event.type === 'rate_limit')).toBe(false);
		expect(events.find((event) => event.type === 'error')).toMatchObject({
			meta: 'zhipu refused the request (code 1113): Insufficient balance',
			reason: 'provider',
		});
		expect(exitCodeFromEvents(events)).toBe(orchestratorExitCodes.providerError);
	});

	const continuation = (message: string) =>
		determineRunContinuation({
			completed: false,
			completedAfterBackendInterruption: false,
			completedFeatureCount: 0,
			completedResultFeature: undefined,
			consecutiveAborts: 0,
			consecutiveContinuableInterruptions: 0,
			consecutiveFlails: 0,
			details: {
				outcome: { status: 'provider_error' },
				providerError: { message },
			} as IterationDetails,
			displayedSummary: 'summary',
			exitCode: orchestratorExitCodes.providerError,
			flailNudgeGrants: 0,
			plan: {
				scope: { maxIterations: 10 },
				stopPolicy: {
					continueOnTimeout: true,
					maxConsecutiveTimeoutRetries: 2,
					quitOnAbort: 0,
					stopFile: '',
					stopWhenDone: true,
				},
			} as Parameters<typeof determineRunContinuation>[0]['plan'],
			recoveredActiveVerification: false,
			stopRequestedAfterRun: false,
		});

	// 1309's own wording ("temporarily unavailable") matches the transient check, which would
	// otherwise continue the run.
	test('an expired plan ends the run, though its wording sounds transient', () => {
		const message = 'Your GLM Coding Plan package has expired and is temporarily unavailable.';
		expect(continuation(`zhipu refused the request (code 1309): ${message}`).kind).toBe(
			'final',
		);
		expect(continuation(message).kind).toBe('continue');
	});
});
