import type { AgentEvent } from 'aidd-shared/backends/types';

import { agentErrorFatality } from 'aidd-shared/backends/error-events';
import {
	bashToolPattern,
	commandFromArgs,
	editToolPattern,
	pathFromArgs,
	readToolPattern,
	writeToolPattern,
} from 'aidd-shared/orchestrator/details/tool-args';
import { type AgentRunResult, orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import type { FinalCheckSummary, IterationError } from './types.ts';

import {
	classifyErrorText,
	cleanProviderMessage,
	commandMatchesErrorType,
	commandOutputFailed,
	commandStatusKnown,
	isProviderExitFallbackMeta,
	providerErrorText,
	requestIdFromProviderText,
} from './classification.ts';
import { recordFinalChecks } from './final-checks.ts';
import { eventTextForClassification } from './shared.ts';

// What one iteration's event stream adds up to, one event at a time. The builder dispatches each
// event to the recorder for its type and reads the totals afterwards; the three recorders were
// one 100-line loop in builder.ts with a complexity of 66, and each branch is a separate concern.
export interface EventAccumulator {
	advisories: string[];
	commands: string[];
	commandStatusEvidence: boolean;
	errors: IterationError[];
	failedCommands: string[];
	filesCreated: string[];
	filesEdited: string[];
	filesRead: string[];
	finalChecks: FinalCheckSummary;
	/** Each command's last known verdict, true when that run failed. */
	lastVerdict: Map<string, boolean>;
	/** The last bash command issued, awaiting its tool_result. */
	pendingCommand: string | undefined;
	providerError: { message: string; requestId?: string } | undefined;
	providerErrorPriority: number;
}

type ToolCallEvent = Extract<AgentEvent, { type: 'tool_call' }>;
type ToolResultEvent = Extract<AgentEvent, { type: 'tool_result' }>;
type AgentErrorEvent = Extract<AgentEvent, { type: 'error' }>;

export function createEventAccumulator(): EventAccumulator {
	return {
		advisories: [],
		commands: [],
		commandStatusEvidence: false,
		errors: [],
		failedCommands: [],
		filesCreated: [],
		filesEdited: [],
		filesRead: [],
		finalChecks: {},
		lastVerdict: new Map(),
		pendingCommand: undefined,
		providerError: undefined,
		providerErrorPriority: -1,
	};
}

export function recordToolCall(acc: EventAccumulator, event: ToolCallEvent): void {
	if (readToolPattern.test(event.tool)) {
		const path = pathFromArgs(event.args);
		if (path) acc.filesRead.push(path);
		return;
	}
	if (writeToolPattern.test(event.tool)) {
		const path = pathFromArgs(event.args);
		if (path) acc.filesCreated.push(path);
		return;
	}
	if (editToolPattern.test(event.tool)) {
		const path = pathFromArgs(event.args);
		if (path) acc.filesEdited.push(path);
		return;
	}
	if (!bashToolPattern.test(event.tool)) return;
	const command = commandFromArgs(event.args);
	if (!command) return;
	acc.commands.push(command);
	acc.pendingCommand = command;
}

// Failed by its exit code, or, with no exit code, by output that reads as a failure or by a
// diagnostic of the kind the command produces.
function commandFailed(
	text: string,
	exitCode: number | undefined,
	command: string | undefined,
	errorType: ReturnType<typeof classifyErrorText>,
): boolean {
	if (exitCode !== undefined) return exitCode !== 0;
	if (commandOutputFailed(text)) return true;
	return (
		command !== undefined &&
		errorType !== undefined &&
		commandMatchesErrorType(command, errorType)
	);
}

// A command's result: whether any status evidence came with it, its failure in the history, and
// its latest verdict, which a later pass of the same command replaces.
function recordCommandVerdict(
	acc: EventAccumulator,
	command: string,
	failed: boolean,
	verdictKnown: boolean,
): void {
	if (verdictKnown) acc.commandStatusEvidence = true;
	if (failed) acc.failedCommands.push(command);
	if (failed || verdictKnown) acc.lastVerdict.set(command, failed);
}

export function recordToolResult(acc: EventAccumulator, event: ToolResultEvent): void {
	const text = eventTextForClassification(event);
	if (text === undefined) return;
	const resultCommand = acc.pendingCommand;
	const errorType = classifyErrorText(text);
	const failed = commandFailed(text, event.exitCode, resultCommand, errorType);
	if (resultCommand !== undefined) {
		acc.pendingCommand = undefined;
		recordFinalChecks(acc.finalChecks, resultCommand, text, event.exitCode);
		const verdictKnown = event.exitCode !== undefined || commandStatusKnown(text);
		recordCommandVerdict(acc, resultCommand, failed, verdictKnown);
	}
	if (failed && errorType !== undefined) {
		acc.errors.push({ message: text.slice(0, 500), type: errorType });
	}
}

// Parsers attach the resolving action to a recognized advisory as `meta.advisory`; an advisory
// without one is pure noise and is dropped rather than reported as something to act on.
function advisoryFromMeta(meta: unknown): string | undefined {
	if (typeof meta !== 'object' || meta === null) return undefined;
	const advisory = (meta as Record<string, unknown>).advisory;
	return typeof advisory === 'string' && advisory.length > 0 ? advisory : undefined;
}

function recordProviderError(
	acc: EventAccumulator,
	event: AgentErrorEvent,
	text: string,
	fatality: ReturnType<typeof agentErrorFatality>,
): void {
	const isExitFallback = isProviderExitFallbackMeta(event.meta);
	const priority = isExitFallback ? 0 : fatality === 'unspecified' ? 1 : 2;
	// The generic {exitCode, stderr} error the parsers emit on process exit trails provider
	// diagnostics. Unspecified item errors outrank it, while an explicitly fatal terminal error
	// (codex turn.failed) outranks both.
	if (priority <= acc.providerErrorPriority) return;
	const providerText = providerErrorText(event.meta) ?? text;
	acc.providerError = { message: cleanProviderMessage(providerText) };
	const requestId = requestIdFromProviderText(providerText) ?? requestIdFromProviderText(text);
	if (requestId !== undefined) acc.providerError.requestId = requestId;
	acc.providerErrorPriority = priority;
}

export function recordAgentError(acc: EventAccumulator, event: AgentErrorEvent): void {
	const fatality = agentErrorFatality(event);
	// A nonfatal event is one a parser explicitly recognized as a known-benign advisory (e.g.
	// codex's skills-context-budget notice), so it never explains an outcome and is dropped
	// whatever the exit code. Reporting it as the provider error made advisories masquerade as
	// the cause of any non-success run that emitted nothing else — a run that failed on
	// missing_aidd_result read as "provider error: Skill descriptions were shortened…". No
	// provider error at all is the honest answer in that case.
	if (fatality === 'nonfatal') {
		const advisory = advisoryFromMeta(event.meta);
		if (advisory !== undefined) acc.advisories.push(advisory);
		return;
	}
	const text = eventTextForClassification(event) ?? event.reason;
	const classified = classifyErrorText(text);
	const fromProvider = event.reason === 'provider' || event.reason === 'provider_flagged';
	if (fromProvider) recordProviderError(acc, event, text, fatality);
	acc.errors.push({
		message: text.slice(0, 500),
		type: fromProvider ? 'provider' : (classified ?? 'general'),
	});
}

/** Errors the backend reported itself. The others tell of aidd ending or not starting it. */
const BACKEND_REASONS: ReadonlySet<string> = new Set([
	'provider',
	'provider_flagged',
	'rate_limit',
	'unknown',
]);

function isBackendFailure(event: AgentEvent): event is AgentErrorEvent {
	return (
		event.type === 'error' &&
		BACKEND_REASONS.has(event.reason) &&
		!isProviderExitFallbackMeta(event.meta) &&
		agentErrorFatality(event) !== 'nonfatal'
	);
}

/** What Codex reports before it tries again. It isn't why the session ended. */
const RETRY_NOTICE = /^Reconnecting\.{3} \d+\/\d+/;

/**
 * Why a session's backend says it failed, in its own words and uncut. An error with a
 * message comes before one that is only data, and a fatal one before any other. Of equals, the last counts.
 * @param session The session as it ended, or undefined when none ran.
 * @returns The reason, or undefined when the session didn't fail or its backend gave none.
 */
export function backendFailureReason(
	session: Pick<AgentRunResult, 'events' | 'exitCode'> | undefined,
): string | undefined {
	if (session === undefined || session.exitCode === orchestratorExitCodes.success)
		return undefined;
	const failures = session.events.filter(isBackendFailure).flatMap((event) => {
		const text = providerErrorText(event.meta);
		if (!text || RETRY_NOTICE.test(text)) return [];
		const isFatal = agentErrorFatality(event) === 'fatal';
		return [{ rank: (text.startsWith('{') ? 0 : 2) + Number(isFatal), text }];
	});
	const best = Math.max(...failures.map(({ rank }) => rank));
	return failures.filter(({ rank }) => rank === best).at(-1)?.text;
}

/**
 * The provider error message a session's events add up to, by the same recorder and precedence
 * the iteration details use. A caller that holds only the events (a mode, which is handed the
 * session result before the details exist) reads the same message the details will carry.
 * @param events The backend events of one session.
 * @returns The message, or undefined when no provider error was recorded.
 */
export function providerErrorMessage(events: readonly AgentEvent[]): string | undefined {
	const acc = createEventAccumulator();
	for (const event of events) {
		if (event.type === 'error') recordAgentError(acc, event);
	}
	return acc.providerError?.message;
}
