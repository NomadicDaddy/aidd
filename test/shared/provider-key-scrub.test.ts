import type { FetchLike } from '../../shared/src/agent/client/types.ts';

import { describe, expect, test } from 'bun:test';

import { OpenAICompatibleAgentClient } from '../../shared/src/agent/client.ts';
import { keyScrubber, PROVIDER_TEXT_WITHHELD } from '../../shared/src/agent/client/keyScrubber.ts';
import { disableAiCallLog } from '../../shared/src/lib/aiCallLog.ts';

disableAiCallLog();

// Made-up keys. The second holds every character JSON writes escaped or may write escaped.
const PLAIN_KEY = 'made-up-key-0001';
const ESCAPED_KEY = 'made/up"key\\0002';

function unicodeEscaped(text: string): string {
	return [...text]
		.map((character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`)
		.join('');
}

async function failure(
	reply: Response,
	apiKey: string,
	provider: 'openai' | 'zhipu' = 'openai',
	stream = false,
): Promise<string> {
	const fetchReply: FetchLike = async () => await Promise.resolve(reply);
	const client = new OpenAICompatibleAgentClient({
		apiKey,
		baseUrl: 'http://127.0.0.1:9/v1',
		fetch: fetchReply,
		model: 'made-up-model',
		provider,
		stream,
	});
	const request = { cwd: '.', prompt: 'hello' };
	const error = await client
		.complete(request, AbortSignal.timeout(5000))
		.then(() => undefined)
		.catch((caught: unknown) => caught);
	expect(error).toBeInstanceOf(Error);
	return (error as Error).message;
}

describe.each([PLAIN_KEY, ESCAPED_KEY])('the error a caller sees for key %s', (apiKey) => {
	const quoted = JSON.stringify(apiKey).slice(1, -1);
	const forms = [apiKey, quoted, quoted.replaceAll('/', '\\/'), unicodeEscaped(apiKey)];

	test.each(forms)('never holds it when a refusal quotes it as %s', async (form) => {
		const message = await failure(
			new Response(`{"error":{"message":"bad key ${form} given"}}`, { status: 401 }),
			apiKey,
		);
		expect(message).toContain('HTTP 401');
		expect(message).toContain('bad key [REDACTED] given');
	});

	test('never holds it when a stream reports an error', async () => {
		const frame = `data: ${JSON.stringify({ error: { message: `bad key ${apiKey} given` } })}\n\n`;
		const message = await failure(
			new Response(frame, { headers: { 'content-type': 'text/event-stream' } }),
			apiKey,
			'openai',
			true,
		);
		expect(message).toContain('stream error');
		expect(message).toContain('bad key [REDACTED] given');
	});

	test('never holds it when the reply is not JSON', async () => {
		const message = await failure(new Response(`${apiKey} is not a key`), apiKey);
		expect(message).toContain('not valid JSON');
		expect(message).not.toContain('made');
	});
});

describe('what a refusal means', () => {
	// Keys that match a part of the reply the client decides by.
	test.each([ESCAPED_KEY, '1113', '"code"', '{'])(
		'is read before key %s is removed',
		async (apiKey) => {
			const body = JSON.stringify({
				error: { code: '1113', message: `no balance ${apiKey}.` },
			});
			const message = await failure(new Response(body, { status: 429 }), apiKey, 'zhipu');
			expect(message).toBe('zhipu refused the request (code 1113): no balance [REDACTED].');
		},
	);

	test('keeps the context-length advice when the key matches its words', async () => {
		const reply = new Response('context length exceeded', { status: 400 });
		const message = await failure(reply, 'context length');
		expect(message).toContain("Raise the model's context length");
		expect(message).toContain('Server said: [REDACTED] exceeded');
	});
});

describe('the key scrubber', () => {
	const scrub = keyScrubber(ESCAPED_KEY);
	const quoted = JSON.stringify(ESCAPED_KEY).slice(1, -1);

	test('withholds text that is not JSON and holds the key escaped', () => {
		expect(scrub(`<p>bad key ${quoted}</p>`)).toBe(PROVIDER_TEXT_WITHHELD);
		expect(scrub(`{"error":"bad key ${quoted}`)).toBe(PROVIDER_TEXT_WITHHELD);
	});

	test('withholds only the value that holds JSON quoting the key', () => {
		const inner = JSON.stringify({ given: ESCAPED_KEY });
		const clean = JSON.parse(scrub(JSON.stringify({ code: 7, detail: inner }))) as unknown;
		expect(clean).toEqual({ code: 7, detail: PROVIDER_TEXT_WITHHELD });
	});

	test('withholds a body that uses the key as a field name', () => {
		expect(scrub(JSON.stringify({ [ESCAPED_KEY]: 1 }))).toBe(PROVIDER_TEXT_WITHHELD);
	});

	test('leaves other text exactly as it came', () => {
		for (const text of [
			'a path C:\\made\\up and "quotes" / slashes',
			'{"id": 12345678901234567890, "path": "C:\\\\models"}',
			`the spelling ${unicodeEscaped(ESCAPED_KEY).replaceAll('\\', '')} is not the key`,
		]) {
			expect(scrub(text)).toBe(text);
		}
	});

	test.each(['\\', '\\u005c', '\\u005cu005c', 'made', 'made/up"key\\'])(
		'does a bounded amount of work on a long run of %s',
		(part) => {
			for (const apiKey of [PLAIN_KEY, ESCAPED_KEY, '\\'.repeat(200), 'a'.repeat(200)]) {
				const started = performance.now();
				keyScrubber(apiKey)(part.repeat(200_000));
				expect(performance.now() - started).toBeLessThan(2000);
			}
		},
	);
});
