import type { AgentEvent } from 'aidd-shared/backends/types';

import { bashToolPattern, commandFromArgs } from 'aidd-shared/orchestrator/details/tool-args';

import type { CommitCredit, GitCommitSummary, WindowCommit } from './commit-types.ts';

import { eventTime } from '../event-clock.ts';

// Whose commit is it? Every commit that lands on the checked-out branch while a run is live is in
// the run's window, a concurrent session's included. A run is credited only with what the evidence
// says it made (run-credits-only-its-own-commits).

export interface CommitAttribution {
	/** Landed in the window and not made by the run, as far as the evidence shows. */
	concurrent: GitCommitSummary[];
	own: GitCommitSummary[];
}

interface ShellCall {
	background: boolean;
	callId: string | undefined;
	commits: boolean;
	endedAtMs: number | undefined;
	open: boolean;
	output: string;
	/** When the event before the call arrived. */
	previousAtMs: number | undefined;
	startedAtMs: number;
}

/** Git's own line for a commit it just made: `[main 1a2b3c4] subject`, `[main (root-commit) …]`. */
const commitLinePattern = /^\[[^\]\n]*?\b([0-9a-f]{7,40})\] /gm;
const commitCommandPattern =
	/\bgit(?:\.exe)?"?(?:\s+(?:-[cC]\s+(?:"[^"]*"|'[^']*'|\S+)|--?[\w-]+(?:=\S+)?))*\s+(?:am|cherry-pick|commit|merge|rebase|revert)\b/;
/** A call and a result this close came in one report; no commit is that quick. */
const togetherMs = 10;
const backgroundResultPattern = /\b(?:running|moved|started)\b[^\n]{0,40}\bbackground\b/i;

/** Shell tools the shared pattern doesn't know: Grok's, Cline's, and Claude Code's on Windows. */
const otherShellToolPattern = /^(powershell|run_commands|run_terminal_command)$/i;

export function isShellTool(tool: string): boolean {
	return bashToolPattern.test(tool) || otherShellToolPattern.test(tool);
}

/** The call's command line; Cline passes a list of them. */
export function commandText(args: unknown): string {
	const { commands } = record(args);
	return (
		commandFromArgs(args) ?? (Array.isArray(commands) ? commands.map(textOf).join('\n') : '')
	);
}

function record(value: unknown): Record<string, unknown> {
	return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/** The text of a tool result: backends report a string, a list of content parts, or a record. */
function textOf(result: unknown): string {
	if (typeof result === 'string') return result;
	if (Array.isArray(result)) return result.map(textOf).join('\n');
	const fields = record(result);
	// Grok's `output` is a list of bytes, with the text beside it in `output_for_prompt`.
	const key = ['output_for_prompt', 'output', 'stdout', 'text', 'result', 'content'].find(
		(name) => fields[name] !== undefined,
	);
	return key === undefined ? '' : textOf(fields[key]);
}

/** The run's shell calls in order, each with the result that answers it, and the output of shell
 * results no call could be found for. */
interface ShellHistory {
	calls: ShellCall[];
	loose: string[];
	/** Whether the backend reported any tool call at all. One that reports an edit but no command
	 * made no commit; one that reports nothing can't tell. */
	reported: boolean;
}

type ToolCallEvent = Extract<AgentEvent, { type: 'tool_call' }>;
type ToolResultEvent = Extract<AgentEvent, { type: 'tool_result' }>;

function shellCall(event: ToolCallEvent, previousAtMs: number | undefined): ShellCall {
	const command = commandText(event.args);
	return {
		background: record(event.args).run_in_background === true || /&\s*$/.test(command),
		callId: event.callId,
		commits: commitCommandPattern.test(command),
		endedAtMs: undefined,
		open: true,
		output: '',
		previousAtMs,
		// A call with no recorded time can't place a commit in time.
		startedAtMs: eventTime(event) ?? Number.POSITIVE_INFINITY,
	};
}

/** The call a result answers: by call id, or, for a backend that reports none, the only one open. */
function answeredCall(calls: readonly ShellCall[], event: ToolResultEvent): ShellCall | undefined {
	const open = calls.filter((call) => call.open);
	if (event.callId !== undefined) return open.find((call) => call.callId === event.callId);
	return open.length === 1 ? open[0] : undefined;
}

/** A result with no call id can be another tool's; one whose tool is unknown may be the shell's. */
function answersShell(event: ToolResultEvent): boolean {
	return isShellTool(event.tool) || event.tool === 'unknown';
}

function recordResult(history: ShellHistory, event: ToolResultEvent): void {
	if (event.callId === undefined && !answersShell(event)) return;
	const output = textOf(event.result);
	const call = answeredCall(history.calls, event);
	if (call !== undefined) {
		call.open = false;
		call.output = output;
		call.endedAtMs = eventTime(event);
		call.background ||= backgroundResultPattern.test(output);
	} else if (answersShell(event)) {
		history.loose.push(output);
	}
}

function shellHistory(events: readonly AgentEvent[]): ShellHistory {
	const reported = events.some(({ type }) => type === 'tool_call' || type === 'tool_result');
	const history: ShellHistory = { calls: [], loose: [], reported };
	let previousAtMs: number | undefined;
	for (const event of events) {
		if (event.type === 'tool_result') recordResult(history, event);
		else if (event.type === 'tool_call' && isShellTool(event.tool))
			history.calls.push(shellCall(event, previousAtMs));
		previousAtMs = eventTime(event) ?? previousAtMs;
	}
	return history;
}

function namesCommit(output: string, hash: string): boolean {
	for (const match of output.matchAll(commitLinePattern)) {
		if (match[1] !== undefined && hash.startsWith(match[1])) return true;
	}
	return false;
}

/** When the call began. OpenCode and Kilo report a call with its result, once it is over; such a call
 * began after the event before it, no later. */
function beganAtMs(call: ShellCall): number {
	const lastedMs = (call.endedAtMs ?? Number.POSITIVE_INFINITY) - call.startedAtMs;
	return lastedMs <= togetherMs ? (call.previousAtMs ?? call.startedAtMs) : call.startedAtMs;
}

/** Whether the commit's time falls inside a commit command of the run's. Git keeps whole seconds,
 * so the call's start is rounded down to its second. A call in the background, or one that never
 * reported back, can have committed at any time until the iteration ended. */
function madeDuring(call: ShellCall, commit: WindowCommit, endedAtMs: number): boolean {
	const end = call.background || call.endedAtMs === undefined ? endedAtMs : call.endedAtMs;
	return (
		commit.committedAtMs >= Math.floor(beganAtMs(call) / 1000) * 1000 &&
		commit.committedAtMs <= end
	);
}

/** How sure it is that the run made the commit; undefined when nothing says it did. */
function creditOf(
	commit: WindowCommit,
	{ calls, loose, reported }: ShellHistory,
	endedAtMs: number,
): CommitCredit | undefined {
	const committing = calls.filter((call) => call.commits);
	if (committing.some((call) => namesCommit(call.output, commit.hash))) return 'proven';
	if (!reported) return 'unknown';
	const readBack = [...calls.map((call) => call.output), ...loose];
	const inferred =
		readBack.some((output) => namesCommit(output, commit.hash)) ||
		committing.some((call) => madeDuring(call, commit, endedAtMs));
	return inferred ? 'inferred' : undefined;
}

/**
 * Tell the run's own commits from those that only landed while it ran.
 * @param input The window's commits, the iteration's events and end, and whose branch it is.
 * @returns The credited commits, each with how sure that is, and the concurrent ones.
 */
export function attributeCommits(input: {
	commits: readonly WindowCommit[];
	endedAtMs: number;
	events: readonly AgentEvent[];
	/** The run works on a branch of its own (a worktree run), where nobody else commits. */
	ownBranch: boolean;
}): CommitAttribution {
	const history = shellHistory(input.events);
	const attribution: CommitAttribution = { concurrent: [], own: [] };
	for (const commit of input.commits) {
		const { hash, subject } = commit;
		const credit =
			creditOf(commit, history, input.endedAtMs) ??
			(input.ownBranch ? 'inferred' : undefined);
		if (credit === undefined) attribution.concurrent.push({ hash, subject });
		else attribution.own.push({ credit, hash, subject });
	}
	return attribution;
}
