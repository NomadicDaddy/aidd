/**
 * Why a provider ended an answer (`finish_reason`), for the agent loop and the direct client alike.
 *
 * Only an ending listed here as finished makes an answer usable. Anything else, a word no provider
 * documents included, leaves a fragment, a refusal or a fault, and its tool calls are not run.
 */

export type TurnEnding =
	/** The output limit was reached. The rest can be asked for. */
	| 'cut_off'
	/** The provider reported a fault of its own. */
	| 'faulted'
	| 'finished'
	/** The conversation no longer fits the model. Another message only makes it longer. */
	| 'out_of_room'
	/** An ending no supported provider documents. */
	| 'unknown'
	/** The provider held the answer back. */
	| 'withheld';

/**
 * The endings the supported providers document, read on 2026-12-27:
 *
 * - OpenAI (SDK, chat_completion.py): stop, length, tool_calls, content_filter, function_call;
 * - xAI (api.x.ai/api-docs/openapi.json): stop, length, end_turn; its tool calls come as tool_calls;
 * - Z.ai (docs.z.ai, chat completion): stop, tool_calls, length, sensitive,
 *   model_context_window_exceeded, network_error;
 * - Ollama (openai/openai.go): stop, tool_calls, length;
 * - LM Studio (docs, tool use): tool_calls. Seen in aidd's own calls: stop, tool_calls.
 */
const ENDINGS: ReadonlyMap<string, TurnEnding> = new Map([
	['content_filter', 'withheld'],
	['end_turn', 'finished'],
	['function_call', 'finished'],
	['length', 'cut_off'],
	['model_context_window_exceeded', 'out_of_room'],
	['network_error', 'faulted'],
	['sensitive', 'withheld'],
	['stop', 'finished'],
	['tool_calls', 'finished'],
]);

/**
 * What the provider's ending means for the answer.
 * @param finishReason The provider's word, or undefined when it sent none, as some local servers do.
 * @returns The ending; `finished` when none was sent.
 */
export function turnEnding(finishReason: string | undefined): TurnEnding {
	if (finishReason === undefined) return 'finished';
	return ENDINGS.get(finishReason) ?? 'unknown';
}

const UNFINISHED_TEXT: Record<Exclude<TurnEnding, 'finished'>, string> = {
	cut_off:
		"cut the response off at its output limit; the model's max output or context length is too small for this prompt",
	// `network_error` is the only one. A run tries again when it reads "network error".
	faulted: 'reported a network error before the response was finished',
	out_of_room: "ran out of room: the conversation no longer fits the model's context window",
	unknown: 'ended the response in a way aidd does not know, so it may be incomplete',
	withheld: 'withheld the response',
};

/**
 * One sentence for an answer that isn't finished, naming the word the provider sent.
 * @param provider Who sent it, as the sentence's subject.
 * @param ending What the word means.
 * @param finishReason The word itself.
 * @returns The sentence.
 */
export function unfinishedText(
	provider: string,
	ending: Exclude<TurnEnding, 'finished'>,
	finishReason: string,
): string {
	return `${provider} ${UNFINISHED_TEXT[ending]} (finish_reason: ${finishReason}).`;
}
