import type { AgentErrorReason, AgentEvent } from '../types.ts';

import { isProviderFlaggedText } from './flagged-text.ts';
import { parseContentBlocks } from './plain-content.ts';
import { firstNumber, firstString, getPath } from './plain-json.ts';
import { createPlainUsageReconciler, type PlainUsageReconciler } from './plain-usage.ts';
import { isRateLimitText } from './rate-limit-text.ts';

function tryJson(line: string): undefined | unknown {
	try {
		return JSON.parse(line);
	} catch {
		return undefined;
	}
}

function isCommandExecutionStartJson(json: unknown): boolean {
	const type = firstString(json, [['type'], ['item', 'type']]);
	return type === 'command_execution';
}

function commandExecutionName(json: unknown): string | undefined {
	return firstString(json, [['command'], ['cmd'], ['item', 'command'], ['item', 'cmd']]);
}

// No tagged line is assistant text: a raw `[ASSISTANT] …` line names no envelope, so it can't
// show the model said it, and accepting it let printed output carry a result marker.
function parseTaggedLine(line: string): AgentEvent | undefined {
	if (line.startsWith('[TOOL USE]')) {
		return { args: undefined, tool: line.replace(/^\[TOOL USE\]\s*/, ''), type: 'tool_call' };
	}
	if (line.startsWith('[TOOL RESULT]')) {
		return {
			result: line.replace(/^\[TOOL RESULT\]\s*/, ''),
			tool: 'unknown',
			type: 'tool_result',
		};
	}
	if (line.startsWith('[RATE_LIMITED]')) {
		return { raw: line, type: 'rate_limit' };
	}
	return undefined;
}

// Claude Code stream-json emits a first-class rate_limit_event carrying the reset epoch;
// only a rejected status means the run is actually throttled (warnings arrive with other
// statuses while the run keeps working).
function parseRateLimitEvent(json: unknown): AgentEvent | undefined {
	const status = firstString(json, [['rate_limit_info', 'status'], ['status']]);
	if (status !== 'rejected') return undefined;
	const resetsAt = firstNumber(json, [['rate_limit_info', 'resetsAt'], ['resetsAt']]);
	return {
		raw: json,
		type: 'rate_limit',
		...(resetsAt !== undefined ? { resetAt: new Date(resetsAt * 1000).toISOString() } : {}),
	};
}

function parseJsonLine(
	json: unknown,
	usage: PlainUsageReconciler,
	toolNames: Map<string, string>,
): AgentEvent[] {
	const events: AgentEvent[] = [];
	const type = firstString(json, [['type']]);
	if (type === 'rate_limit_event') {
		const event = parseRateLimitEvent(json);
		return event === undefined ? [] : [event];
	}
	// Claude Code emits tool_progress while a long-running tool is still active. These envelopes
	// repeat the tool name but carry no invocation arguments or result, so they are liveness
	// bookkeeping rather than new calls. The process backend still streams the line through
	// raw_log before parsing it, preserving the verbatim transcript for Raw view and Copy all.
	if (type === 'tool_progress') return [];
	const commandExecution = isCommandExecutionStartJson(json);
	const command = commandExecutionName(json);
	if (commandExecution && command) {
		events.push({ args: { command }, tool: 'bash', type: 'tool_call' });
	}
	// Only an assistant message, or a result that didn't fail, is the model speaking. User and
	// system envelopes carry echoed input and notes, and their text must never become a result.
	// The envelope's own type decides when it has one: a `user` envelope wrapping a message that
	// claims the assistant role is still user input. The role counts only on an untyped line.
	const fromAssistant =
		type === undefined
			? firstString(json, [['message', 'role']]) === 'assistant'
			: type === 'assistant';
	const speaks = fromAssistant || (type === 'result' && getPath(json, ['is_error']) !== true);
	const blockEvents = parseContentBlocks(json, toolNames, fromAssistant);
	if (blockEvents.length > 0) {
		events.push(...blockEvents);
	}
	const assistant = !speaks
		? undefined
		: firstString(json, [
				['delta'],
				['text'],
				['message'],
				['content'],
				['output_text'],
				['result'],
				['item', 'text'],
				['item', 'delta'],
				['item', 'message'],
			]);
	if (assistant && type !== 'error') events.push({ chunk: assistant, type: 'assistant_text' });

	const tool = firstString(json, [
		['tool_name'],
		['name'],
		['tool', 'name'],
		['call', 'name'],
		['item', 'name'],
		['item', 'tool_name'],
	]);
	if (tool) {
		events.push({
			args:
				getPath(json, ['arguments']) ??
				getPath(json, ['input']) ??
				getPath(json, ['args']) ??
				getPath(json, ['item', 'arguments']) ??
				getPath(json, ['item', 'input']),
			tool,
			type: 'tool_call',
		});
	}

	const toolResult =
		getPath(json, ['output']) ??
		getPath(json, ['item', 'output']) ??
		getPath(json, ['item', 'result']);
	if (toolResult !== undefined) {
		events.push({
			result: toolResult,
			tool: tool ?? (command ? 'bash' : 'unknown'),
			type: 'tool_result',
		});
	}

	events.push(...usage.usageEvents(json));

	const errorMessage = firstString(json, [
		['message'],
		['error'],
		['error', 'message'],
		['result'],
	]);
	if (type === 'error' || getPath(json, ['is_error']) === true) {
		const rateLimited =
			isRateLimitText(errorMessage) ||
			getPath(json, ['api_error_status']) === 429 ||
			getPath(json, ['error']) === 'rate_limit';
		if (rateLimited) {
			events.push({ raw: json, type: 'rate_limit' });
			events.push({ meta: json, reason: 'rate_limit', type: 'error' });
		} else {
			events.push({
				meta: json,
				reason: isProviderFlaggedText(errorMessage) ? 'provider_flagged' : 'provider',
				type: 'error',
			});
		}
	}
	return events;
}

// Claude Code's closing `result` envelope repeats the final assistant message's text verbatim,
// so emitting it again prints the answer twice. A result that says something the stream did not
// (or arrives with no message before it) still surfaces.
function dropRepeatedFinalAnswer(
	json: unknown,
	events: AgentEvent[],
	lastText: string | undefined,
): AgentEvent[] {
	if (lastText === undefined || firstString(json, [['type']]) !== 'result') return events;
	return events.filter((event) => event.type !== 'assistant_text' || event.chunk !== lastText);
}

/**
 * Line parser for the plain backend. Stateful: token accounting must reconcile a transcript's
 * repeated per-message usage against its terminal cumulative total (see `plain-usage.ts`), a tool
 * result is named from the call it answers (see `plain-content.ts`), and the closing result must be
 * compared with the text already streamed, so a caller streaming a whole run needs one instance
 * for that run.
 */
export function createPlainBackendParser(): { parseLine: (line: string) => AgentEvent[] } {
	const usage = createPlainUsageReconciler();
	const toolNames = new Map<string, string>();
	let lastText: string | undefined;
	return {
		parseLine(line): AgentEvent[] {
			if (!line.trim()) return [];
			const tagged = parseTaggedLine(line);
			if (tagged) return [tagged];
			const json = tryJson(line);
			if (json === undefined) return [];
			const events = dropRepeatedFinalAnswer(
				json,
				parseJsonLine(json, usage, toolNames),
				lastText,
			);
			for (const event of events) {
				if (event.type === 'assistant_text') lastText = event.chunk;
			}
			return events;
		},
	};
}

export interface FinalizePlainBackendInput {
	exitCode: null | number;
	/** True when a structured provider_flagged error was already seen during the stream. */
	sawProviderFlagged?: boolean;
	sawRateLimit: boolean;
	stderr: string;
	stdout: string;
}

/**
 * The tail every process backend shares: rate limit, exit error and done. Unparsed stdout is not
 * promoted to assistant text here: it already reached the run log as raw_log, and treating it as
 * the model's answer let any printed result marker be taken as a structured result.
 * @param input The finished process's output and what the stream already reported.
 * @returns The closing events.
 */
export function finalizePlainBackend(input: FinalizePlainBackendInput): AgentEvent[] {
	const { exitCode, sawProviderFlagged, sawRateLimit, stderr, stdout } = input;
	const combined = [stdout, stderr].filter(Boolean).join('\n');
	const events: AgentEvent[] = [];
	if (isRateLimitText(combined) && !sawRateLimit) {
		events.push({ raw: combined, type: 'rate_limit' });
	}
	if ((exitCode ?? 1) !== 0) {
		// Honor structured rate-limit and content-flag events seen during the stream:
		// exitCodeFromEvents reads the LAST error, so this trailing exit-fallback must not
		// downgrade a throttled or flagged run back to a generic provider error. The flagged
		// signal comes only from the structured flag (never from scanning `combined` — the word
		// "flagged" is too common in ordinary transcripts to trust in stream soup).
		const reason: AgentErrorReason =
			sawRateLimit || isRateLimitText(combined)
				? 'rate_limit'
				: sawProviderFlagged
					? 'provider_flagged'
					: 'provider';
		events.push({ meta: { exitCode, stderr }, reason, type: 'error' });
	}
	events.push({ exitCode: exitCode ?? 1, filesModified: [], type: 'done' });
	return events;
}

export function parsePlainBackendOutput(
	stdout: string,
	stderr: string,
	exitCode: null | number,
): AgentEvent[] {
	const events: AgentEvent[] = [];
	const combined = [stdout, stderr].filter(Boolean).join('\n');
	const parser = createPlainBackendParser();
	for (const line of combined.split(/\r?\n/)) {
		events.push(...parser.parseLine(line));
	}
	const sawRateLimit = events.some((event) => event.type === 'rate_limit');
	const sawProviderFlagged = events.some(
		(event) => event.type === 'error' && event.reason === 'provider_flagged',
	);
	events.push(
		...finalizePlainBackend({
			exitCode,
			sawProviderFlagged,
			sawRateLimit,
			stderr,
			stdout,
		}),
	);
	return events;
}
