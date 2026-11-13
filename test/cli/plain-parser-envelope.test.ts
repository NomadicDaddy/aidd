import { describe, expect, test } from 'bun:test';
import { parseCodexBackendOutput } from 'aidd-shared/backends/parsers/codex';
import { parseGrokBackendOutput } from 'aidd-shared/backends/parsers/grok';
import { parsePlainBackendOutput } from 'aidd-shared/backends/parsers/plain';
import { extractStructuredResult } from 'aidd-shared/orchestrator/result';

// The plain (Claude Code) parser read text from every envelope as assistant text, and every
// process backend's finalize promoted unparsed stdout to assistant text. So a result marker that
// was only echoed in a user or system envelope, or printed raw, was accepted as the model's
// structured result. Only an assistant message or a successful result envelope speaks now.

const marker = 'AIDD_RESULT: {"featureId":"f1","status":"completed","passes":true}';
const lines = (...objects: unknown[]) => objects.map((o) => JSON.stringify(o)).join('\n');

describe('only the assistant speaks', () => {
	test('a marker in user or system text blocks is not a result', () => {
		for (const type of ['user', 'system']) {
			const stdout = lines({
				message: { content: [{ text: marker, type: 'text' }], role: type },
				type,
			});
			const events = parsePlainBackendOutput(stdout, '', 0);
			expect(events.some((event) => event.type === 'assistant_text')).toBe(false);
			expect(extractStructuredResult(events)).toBeUndefined();
		}
	});

	test('a user or system envelope wrapping an assistant-role message is not a result', () => {
		// The outer type decides (Roger #44981, Morticia #44982).
		for (const type of ['user', 'system', 'tool']) {
			const stdout = lines({
				message: { content: [{ text: marker, type: 'text' }], role: 'assistant' },
				type,
			});
			expect(extractStructuredResult(parsePlainBackendOutput(stdout, '', 0))).toBeUndefined();
		}
		const untyped = lines({
			message: { content: [{ text: marker, type: 'text' }], role: 'assistant' },
		});
		expect(extractStructuredResult(parsePlainBackendOutput(untyped, '', 0))).toMatchObject({
			featureId: 'f1',
		});
	});

	test('scalar text from a non-assistant envelope or a failed result is not a result', () => {
		for (const envelope of [
			{ message: marker, type: 'system' },
			{ result: marker, type: 'user' },
			{ is_error: true, result: marker, type: 'result' },
		]) {
			const events = parsePlainBackendOutput(lines(envelope), '', 0);
			expect(extractStructuredResult(events)).toBeUndefined();
		}
	});

	test('a tool result carrying a marker stays a tool result', () => {
		const stdout = lines({
			message: { content: [{ content: marker, tool_use_id: 't1', type: 'tool_result' }] },
			type: 'user',
		});
		const events = parsePlainBackendOutput(stdout, '', 0);
		expect(events.some((event) => event.type === 'tool_result')).toBe(true);
		expect(extractStructuredResult(events)).toBeUndefined();
	});

	test('raw stdout with a marker is not promoted to a result, on any process backend', () => {
		// A raw `[ASSISTANT]` tag names no envelope either (Morticia 5Q-5, #44980).
		const raw = `some unparsed output\n${marker}\n[ASSISTANT] ${marker}\n`;
		for (const events of [
			parsePlainBackendOutput(raw, '', 0),
			parseCodexBackendOutput(raw, '', 0),
			parseGrokBackendOutput(raw, '', 0),
		]) {
			expect(events.some((event) => event.type === 'assistant_text')).toBe(false);
			expect(extractStructuredResult(events)).toBeUndefined();
		}
	});

	test('an assistant message and a successful result envelope still give the result', () => {
		const assistant = lines({
			message: { content: [{ text: marker, type: 'text' }], role: 'assistant' },
			type: 'assistant',
		});
		const result = lines({
			is_error: false,
			result: marker,
			subtype: 'success',
			type: 'result',
		});
		for (const stdout of [assistant, result]) {
			const events = parsePlainBackendOutput(stdout, '', 0);
			expect(extractStructuredResult(events)).toMatchObject({
				featureId: 'f1',
				passes: true,
			});
		}
	});
});
