import type { AgentEvent } from '../types.ts';

import { getPath } from './plain-json.ts';

/**
 * Claude Code message content blocks. A `tool_result` names its call only by `tool_use_id`, so
 * the blocks are read with a map of the call ids seen so far: the result gets its tool's name,
 * and both events carry the id, which pairs a result with its own call even when subagent calls
 * interleave with the parent's or a call never reports back.
 *
 * A text block is the model speaking only inside an assistant message. The same blocks appear in
 * user and system envelopes (an echoed prompt, a hook's note), and reading those as assistant text
 * let echoed input supply a structured result, so their text is left out; their tool results stay.
 * @param json One parsed line.
 * @param toolNames The tool names by call id seen so far, updated in place.
 * @param fromAssistant Whether the envelope is an assistant message.
 * @returns The events the blocks carry.
 */
export function parseContentBlocks(
	json: unknown,
	toolNames: Map<string, string>,
	fromAssistant: boolean,
): AgentEvent[] {
	const events: AgentEvent[] = [];
	const content = getPath(json, ['message', 'content']) ?? getPath(json, ['content']);
	if (!Array.isArray(content)) return events;
	for (const block of content) {
		if (typeof block !== 'object' || block === null) continue;
		const record = block as Record<string, unknown>;
		const callId = typeof record.id === 'string' && record.id ? record.id : undefined;
		if (record.type === 'text') {
			if (fromAssistant && typeof record.text === 'string' && record.text.length > 0) {
				events.push({ chunk: record.text, type: 'assistant_text' });
			}
		} else if (record.type === 'tool_use') {
			if (typeof record.name === 'string') {
				if (callId !== undefined) toolNames.set(callId, record.name);
				events.push({
					args: record.input,
					...(callId === undefined ? {} : { callId }),
					tool: record.name,
					type: 'tool_call',
				});
			}
		} else if (record.type === 'tool_result' && record.content !== undefined) {
			const useId =
				typeof record.tool_use_id === 'string' && record.tool_use_id
					? record.tool_use_id
					: undefined;
			events.push({
				...(useId === undefined ? {} : { callId: useId }),
				result: record.content,
				tool: (useId === undefined ? undefined : toolNames.get(useId)) ?? 'unknown',
				type: 'tool_result',
			});
		}
	}
	return events;
}
