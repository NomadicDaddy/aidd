import type { FetchLike } from '../../shared/src/agent/client/types.ts';

import { describe, expect, test } from 'bun:test';

import { OpenAICompatibleAgentClient } from '../../shared/src/agent/client.ts';
import { keyScrubber } from '../../shared/src/agent/client/keyScrubber.ts';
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

describe('the key scrubber', () => {
	test('keeps a Z.ai refusal readable, so it still ends the run', async () => {
		const body = JSON.stringify({
			error: { code: '1113', message: `no balance ${ESCAPED_KEY}` },
		});
		const message = await failure(new Response(body, { status: 429 }), ESCAPED_KEY, 'zhipu');
		expect(message).not.toContain('HTTP 429');
		expect(message).not.toContain('made');
	});

	test('leaves other text alone', () => {
		const text = 'a path C:\\made\\up and "quotes" / slashes';
		expect(keyScrubber(ESCAPED_KEY)(text)).toBe(text);
	});

	test('stays quick on a long run of backslashes', () => {
		const started = performance.now();
		keyScrubber(ESCAPED_KEY)('\\'.repeat(1_000_000));
		expect(performance.now() - started).toBeLessThan(2000);
	});
});
