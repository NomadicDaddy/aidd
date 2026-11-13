import { describe, expect, test } from 'bun:test';
import {
	MAX_STREAM_LINE_CHARS,
	MAX_STREAM_TOOL_CALLS,
	readChatCompletionStream,
} from 'aidd-shared/agent/client/stream';

// Only content, reasoning and tool arguments were counted against the stream cap. A provider
// could send an endless unterminated line, ignored frames, or huge tool names and ids, and the
// reader kept all of it. Every byte now counts before decoding, and each overflow cancels the
// reader with a bounded message.

interface Probe {
	cancelled: () => boolean;
	response: Response;
}

/**
 * A stream of the given chunks that records whether the reader cancelled it. Like a live provider
 * connection it stays open after its last chunk, so only the reader's own cancel can end it.
 */
function sse(chunks: string[]): Probe {
	const encoder = new TextEncoder();
	let cancelled = false;
	let index = 0;
	const stream = new ReadableStream<Uint8Array>({
		cancel() {
			cancelled = true;
		},
		pull(controller) {
			const chunk = chunks[index];
			index += 1;
			if (chunk !== undefined) controller.enqueue(encoder.encode(chunk));
		},
	});
	return {
		cancelled: () => cancelled,
		response: new Response(stream, { headers: { 'content-type': 'text/event-stream' } }),
	};
}

const frame = (body: unknown) => `data: ${JSON.stringify(body)}\n\n`;
const toolDelta = (call: Record<string, unknown>) =>
	frame({ choices: [{ delta: { tool_calls: [call] } }] });

async function rejects(probe: Probe, options: Parameters<typeof readChatCompletionStream>[2]) {
	let message = '';
	await readChatCompletionStream(probe.response, 'zhipu', options).catch((error: unknown) => {
		message = String(error);
	});
	expect(message).toContain('aborting a runaway stream');
	expect(message.length).toBeLessThan(300);
	expect(probe.cancelled()).toBe(true);
}

describe('stream limits count everything the provider sends', () => {
	// Each probe sends chunks well under the ceiling that cross it only together, so every kind of
	// ignored material is shown to count on its own (Roger #45054).
	for (const [kind, piece] of [
		['comments', `: ${'x'.repeat(1000)}\n`],
		['ignored data frames', frame({ ignored: 'y'.repeat(1000) })],
	] as const) {
		test(`${kind} count toward the byte ceiling`, async () => {
			expect(piece.length).toBeLessThan(1100);
			await rejects(sse(Array.from({ length: 5 }, () => piece)), { maxBytes: 4096 });
		});
	}

	test('a line that never ends is refused before it grows past the line limit', async () => {
		const piece = 'data: {"choices":"'.padEnd(1024 * 1024, 'z');
		const chunks = Array.from({ length: 9 }, () => piece);
		await rejects(sse(chunks), {});
		expect(MAX_STREAM_LINE_CHARS).toBe(8 * 1024 * 1024);
	});

	test('tool names and ids count toward the accumulated cap', async () => {
		const huge = 'n'.repeat(4096);
		for (const call of [
			{ function: { name: huge }, id: 'c1', index: 0 },
			{ function: { name: 'Read' }, id: huge, index: 0 },
		]) {
			await rejects(sse([toolDelta(call)]), { maxChars: 1024 });
		}
	});

	test('more tool calls than the limit are refused', async () => {
		const calls = Array.from({ length: MAX_STREAM_TOOL_CALLS + 1 }, (_, index) => ({ index }));
		await rejects(sse([frame({ choices: [{ delta: { tool_calls: calls } }] })]), {});
	});

	test('ordinary fragmented text, reasoning, usage and tool calls still read', async () => {
		const probe = sse([
			'data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}\n',
			'\ndata: {"choices":[{"delta":{"content":"Hel',
			'lo"}}]}\n\n',
			toolDelta({
				function: { arguments: '{"path":', name: 'read_file' },
				id: 'c1',
				index: 0,
			}),
			toolDelta({ function: { arguments: '"a.ts"}' }, index: 0 }),
			frame({ choices: [{ finish_reason: 'tool_calls' }], usage: { completion_tokens: 3 } }),
			'data: [DONE]\n\n',
		]);
		const result = await readChatCompletionStream(probe.response, 'zhipu', {
			maxBytes: 64 * 1024,
			maxChars: 1024,
		});
		const message = result.choices?.[0]?.message;
		expect(message?.content).toBe('Hello');
		expect(message?.tool_calls?.[0]).toMatchObject({
			function: { arguments: '{"path":"a.ts"}', name: 'read_file' },
			id: 'c1',
		});
		expect(result.usage).toMatchObject({ completion_tokens: 3 });
	});
});
