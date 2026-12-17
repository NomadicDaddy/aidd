// A stub OpenAI-compatible provider for a real native run: the native agent loop sends it each
// turn, and it answers from a script with either a `bash` tool call, which the real native tool
// runs as a child of the run, or a final message. Nothing leaves the machine.

/** One scripted answer: a command for the bash tool, or the final text. */
export type StubReply = { command: string } | { content: string };

interface ChatMessage {
	content?: unknown;
	role?: string;
}

export interface StubProvider {
	/** The base URL to give the run as NATIVE_BASE_URL. */
	baseUrl: string;
	stop: () => void;
	/** The output of every tool call the run sent back, in order. */
	toolOutputs: string[];
}

function message(reply: StubReply, turn: number): Record<string, unknown> {
	if ('content' in reply) return { content: reply.content, role: 'assistant' };
	const call = {
		function: { arguments: JSON.stringify({ command: reply.command }), name: 'bash' },
		id: `call_${String(turn)}`,
		type: 'function',
	};
	return { content: null, role: 'assistant', tool_calls: [call] };
}

function finishReason(reply: StubReply): string {
	return 'content' in reply ? 'stop' : 'tool_calls';
}

function streamed(reply: StubReply, turn: number): Response {
	const { tool_calls: calls, ...rest } = message(reply, turn);
	const delta = Array.isArray(calls)
		? { ...rest, tool_calls: calls.map((call: object) => ({ index: 0, ...call })) }
		: rest;
	const frames = [
		{ choices: [{ delta, finish_reason: null, index: 0 }] },
		{
			choices: [{ delta: {}, finish_reason: finishReason(reply), index: 0 }],
			usage: { completion_tokens: 1, prompt_tokens: 1 },
		},
	];
	const body = `${frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('')}data: [DONE]\n\n`;
	return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

function whole(reply: StubReply, turn: number): Response {
	return Response.json({
		choices: [{ finish_reason: finishReason(reply), index: 0, message: message(reply, turn) }],
		usage: { completion_tokens: 1, prompt_tokens: 1 },
	});
}

/**
 * Start the stub on a free loopback port.
 * @param script - Answers turn n (from 0) given the output of the last tool call, if any.
 * @returns The provider's base URL, the tool outputs it received, and its stop.
 */
export function startStubProvider(
	script: (turn: number, lastToolOutput: string | undefined) => Promise<StubReply>,
): StubProvider {
	const toolOutputs: string[] = [];
	let turn = 0;
	const server = Bun.serve({
		fetch: async (request) => {
			const body = (await request.json()) as { messages?: ChatMessage[]; stream?: boolean };
			const last = body.messages?.at(-1);
			const output = last?.role === 'tool' ? String(last.content) : undefined;
			if (output !== undefined) toolOutputs.push(output);
			const reply = await script(turn, output);
			turn += 1;
			return body.stream === true ? streamed(reply, turn) : whole(reply, turn);
		},
		hostname: '127.0.0.1',
		port: 0,
	});
	return {
		baseUrl: `http://127.0.0.1:${String(server.port)}/v1`,
		stop: () => void server.stop(true),
		toolOutputs,
	};
}
