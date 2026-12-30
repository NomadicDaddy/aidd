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

import type { FinalCheckStatus, FinalCheckSummary, IterationError } from './types.ts';

import {
	classifyErrorText,
	classifyFinalCheckCommand,
	cleanProviderMessage,
	commandMatchesErrorType,
	commandOutputFailed,
	commandStatusKnown,
	failureNamesAnotherStep,
	finalCheckStatusFromOutput,
	isProviderExitFallbackMeta,
	providerErrorText,
	requestIdFromProviderText,
	showsNoOwnFailure,
} from './classification.ts';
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

// A non-zero exit code is a failure. A zero one is the shell line's, not necessarily the gate's
// (`gate; echo; tail` exits with the tail's status), so the output's own verdict comes first and
// the zero decides only when the output gives none (Morticia and Roger on deeper's Director run,
// iteration 038).
function shellLineStatus(text: string, exitCode: number | undefined): FinalCheckStatus | undefined {
	if (exitCode !== undefined && exitCode !== 0) return 'failed';
	return finalCheckStatusFromOutput(text) ?? (exitCode === 0 ? 'passed' : undefined);
}

function takeBack(
	acc: EventAccumulator,
	check: keyof FinalCheckSummary,
	earlier: FinalCheckStatus,
): void {
	if (acc.finalChecks[check] === earlier) delete acc.finalChecks[check];
}

// A result that answers a final-check command records that check's status.
function recordFinalCheck(
	acc: EventAccumulator,
	command: string,
	text: string,
	exitCode: number | undefined,
): void {
	acc.pendingCommand = undefined;
	const check = classifyFinalCheckCommand(command);
	if (check === undefined) return;
	const status = shellLineStatus(text, exitCode);
	if (status === undefined) {
		// Claude Code sends no exit code for a command that worked, so this may be the green run
		// after a repair. It proves no pass, but the earlier failure no longer holds.
		if (showsNoOwnFailure(check, text)) takeBack(acc, check, 'failed');
	} else if (status === 'passed' || !failureNamesAnotherStep(check, command, text)) {
		acc.finalChecks[check] = status;
	} else {
		// The check may have run and passed, or not run at all, so an earlier pass no longer holds.
		takeBack(acc, check, 'passed');
	}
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
		recordFinalCheck(acc, resultCommand, text, event.exitCode);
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
