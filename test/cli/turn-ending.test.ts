import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { OpenAICompatibleAgentClient } from 'aidd-shared/agent/client';
import { completeDirectAiText } from 'aidd-shared/agent/directAi';
import { runAgentLoop } from 'aidd-shared/agent/loop';
import type { AgentEvent, PromptInput } from 'aidd-shared/backends/types';
import { disableAiCallLog } from 'aidd-shared/lib/aiCallLog';

import { testTempDir } from '../_helpers/temp.ts';

// unfinished-provider-answers-are-refused: the real client, given a provider's answer, through the
// direct call and through the agent loop.
disableAiCallLog();

const FINISHED = ['stop', 'tool_calls', 'end_turn', 'function_call'];
/** Each ending that refuses the answer, with the loop's reason and a word its message must hold. */
const REFUSED = [
	['content_filter', 'provider_flagged', 'withheld'],
	['sensitive', 'provider_flagged', 'withheld'],
	['model_context_window_exceeded', 'provider', 'ran out of room'],
	['network_error', 'provider', 'network error'],
	['made_up_by_this_test', 'provider', 'does not know'],
] as const;

interface Reply {
	content?: null | string;
	finish?: string;
	/** Adds a tool call that writes this file. */
	writes?: string;
}

function answer({ content = 'partial answ', finish, writes }: Reply, stream: boolean): Response {
	const call = {
		function: {
			arguments: JSON.stringify({ content: 'written', path: writes }),
			name: 'write_file',
		},
		id: 'call_1',
		index: 0,
		type: 'function',
	};
	const message = { content, ...(writes !== undefined && { tool_calls: [call] }) };
	const ending = finish === undefined ? {} : { finish_reason: finish };
	if (!stream) return Response.json({ choices: [{ message, ...ending }] });
	const frames = [{ choices: [{ delta: message }] }, { choices: [{ delta: {}, ...ending }] }];
	const body = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('');
	return new Response(`${body}data: [DONE]\n\n`, {
		headers: { 'content-type': 'text/event-stream' },
	});
}

/** A client config whose provider gives these replies in turn, and the requests it received. */
function provider(replies: Reply[], stream = false) {
	const requests: { messages: { content: unknown; role: string }[] }[] = [];
	const config = {
		baseUrl: 'https://provider.example/v1',
		fetch: async (_url: string, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)) as (typeof requests)[number]);
			return answer(replies[requests.length - 1] ?? { finish: 'stop' }, stream);
		},
		model: 'm',
		provider: 'test',
		stream,
	};
	return { config, requests };
}

async function direct(reply: Reply): Promise<string | undefined> {
	const { config } = provider([reply]);
	const resolution = { config, reasoningEffort: 'low', timeoutSeconds: 5 } as const;
	return await completeDirectAiText(resolution, { cwd: '.', prompt: 'summarize' });
}

async function loop(replies: Reply[], stream: boolean) {
	const cwd = await testTempDir('aidd-turn-ending-');
	const { config, requests } = provider(replies, stream);
	const input: PromptInput = { cwd, text: 'work' };
	const events: AgentEvent[] = [];
	for await (const event of runAgentLoop(input, {
		client: new OpenAICompatibleAgentClient(config),
	})) {
		events.push(event);
	}
	return { events, requests, wrote: existsSync(join(cwd, 'made.txt')) };
}

describe('the direct client', () => {
	test.each(FINISHED)('%s is a finished answer', async (finish) => {
		expect(await direct({ finish })).toBe('partial answ');
	});

	test('no ending at all is a finished answer', async () => {
		expect(await direct({})).toBe('partial answ');
	});

	test.each([...REFUSED, ['length', '', 'cut the response off']])(
		'%s is refused and named',
		async (finish, _reason, words) => {
			for (const reply of [
				{ finish },
				{ content: null, finish },
				{ finish, writes: 'made.txt' },
			]) {
				const refused = expect(direct(reply)).rejects;
				await refused.toMatchObject({
					finishReason: finish,
					message: expect.stringMatching(
						new RegExp(`${words}.*\\(finish_reason: ${finish}\\)`),
					),
					name: 'DirectAiIncompleteError',
				});
			}
		},
	);
});

describe.each([true, false])('the agent loop, streaming %p', (stream) => {
	test.each(REFUSED)('%s ends the run and runs no tool', async (finish, reason, words) => {
		for (const reply of [
			{ finish },
			{ content: null, finish },
			{ finish, writes: 'made.txt' },
		]) {
			const { events, requests, wrote } = await loop([reply], stream);
			const error = events.find((event) => event.type === 'error');
			expect(error).toMatchObject({ reason });
			expect(JSON.stringify(error)).toContain(words);
			expect(JSON.stringify(error)).toContain(`finish_reason: ${finish}`);
			expect(events.at(-1)).toMatchObject({ exitCode: 8, type: 'done' });
			expect(events.some((event) => event.type === 'tool_call')).toBe(false);
			expect(requests).toHaveLength(1);
			expect(wrote).toBe(false);
		}
	});

	test.each([...FINISHED, undefined])('%p finishes, and its tools run', async (finish) => {
		const ending = finish === undefined ? {} : { finish };
		const plain = await loop([{ content: 'All done.', ...ending }], stream);
		expect(plain.events.at(-1)).toMatchObject({ exitCode: 0, type: 'done' });

		const replies = [
			{ ...ending, writes: 'made.txt' },
			{ content: 'All done.', ...ending },
		];
		const tools = await loop(replies, stream);
		expect(tools.wrote).toBe(true);
		expect(tools.events.at(-1)).toMatchObject({ exitCode: 0, type: 'done' });
	});

	test('length asks for the rest, and a tool call in it is not run', async () => {
		for (const content of ['partial answ', null]) {
			const { events, requests, wrote } = await loop(
				[
					{ content, finish: 'length', writes: 'made.txt' },
					{ content: 'All done.', finish: 'stop' },
				],
				stream,
			);
			expect(wrote).toBe(false);
			expect(events.at(-1)).toMatchObject({ exitCode: 0, type: 'done' });
			const sent = requests[1]?.messages ?? [];
			expect(String(sent.at(-1)?.content)).toContain('Any tool call in it was not run');
			// The cut-off call isn't sent back, and neither is an empty message.
			expect(JSON.stringify(sent)).not.toContain('call_1');
			expect(sent.every((message) => message.content !== null)).toBe(true);
		}
	});
});
