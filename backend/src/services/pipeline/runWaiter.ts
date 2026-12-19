import { setTimeout as sleep } from 'node:timers/promises';

import type { WebRunStatus } from '../../types.ts';
import type { RunService } from '../runService.ts';
import type { RunRow } from './types.ts';

import { terminalAgentMessage } from '../run/staleResultRecovery.ts';
import { TERMINAL_STATUSES } from '../run/types.ts';
import { RUN_WAIT_MAX_MS } from './constants.ts';
import { formatForwardedAgentMessage, formatOutputSummary } from './helpers.ts';

// Isolate run polling and backstop logic so it can be tested independently of StepExecutor. A
// session stop does not end the wait: it asks the run to stop (the stop file ends it at its next
// iteration boundary) and keeps waiting, so the step records what the run actually did and the
// session holds its place until then. A force stop kills the run instead, escalating a graceful
// request this waiter already sent. The deadline only exists so a step cannot block a session
// forever on a run row that never becomes terminal. A run is finished by the run layer's own list,
// which counts a parked run (waiting_approval: held for review, or parked on a merge conflict) as
// finished: its CLI has exited, so nothing it waits on can change.
type StopRequest = 'force' | 'graceful';

export class RunWaiter {
	private readonly runService: RunService;
	private readonly stopFlags: Set<string>;
	private readonly forceStopFlags: Set<string>;

	constructor(input: {
		forceStopFlags: Set<string>;
		runService: RunService;
		stopFlags: Set<string>;
	}) {
		this.runService = input.runService;
		this.stopFlags = input.stopFlags;
		this.forceStopFlags = input.forceStopFlags;
	}

	async waitForRun(runId: string, sessionId: string): Promise<RunRow> {
		let deadline = Date.now() + RUN_WAIT_MAX_MS;
		let lastHeartbeat: null | number = null;
		let sent: StopRequest | undefined;
		for (;;) {
			const run = await this.runService.getRun(runId);
			if (run && TERMINAL_STATUSES.has(run.status as WebRunStatus)) return run;
			// The backstop bounds execution, not admission: time spent queued behind the run
			// ceiling must not fail the step, so the clock starts once the run is admitted.
			if (run?.status === 'queued') deadline = Date.now() + RUN_WAIT_MAX_MS;
			// What the bound is actually for is a row nothing is working on any more — an orphan
			// left 'running' by a process kill. A live run writes its heartbeat every few seconds,
			// so an advancing heartbeat restarts the clock. Measuring elapsed time instead aborted
			// a coding run that was working the whole time and had an hour left to go: the step
			// failed, the run carried on detached, and the review and documentation steps behind it
			// never ran.
			const heartbeat = run?.heartbeatAt ?? null;
			if (heartbeat !== null && heartbeat !== lastHeartbeat) {
				lastHeartbeat = heartbeat;
				deadline = Date.now() + RUN_WAIT_MAX_MS;
			}
			// Session Stop asks (or, forced, kills) every run it can see, but a run linked after that
			// (or one re-attached by a restart) is only known here. Asking twice is harmless: the stop
			// file is idempotent, and a run that already ended answers with an error that changes
			// nothing.
			const request = this.pendingStop(sessionId, sent);
			if (request !== undefined) {
				sent = request;
				await this.sendStop(runId, request).catch(() => undefined);
				continue;
			}
			if (Date.now() >= deadline) {
				throw new Error(
					`Run ${runId} has not reached a terminal state or written a heartbeat in ` +
						`${RUN_WAIT_MAX_MS} ms; aborting the waiting step instead of blocking the ` +
						'pipeline session forever.',
				);
			}
			await sleep(200);
		}
	}

	/**
	 * The stop request this waiter still owes its run. A force stop is owed even after a graceful
	 * one: an explicit force must never be downgraded to waiting for the iteration boundary.
	 * @param sessionId The session the run belongs to.
	 * @param sent The request this waiter already sent, if any.
	 * @returns The request to send now, or undefined when nothing more is owed.
	 */
	private pendingStop(sessionId: string, sent: StopRequest | undefined): StopRequest | undefined {
		if (sent !== 'force' && this.forceStopFlags.has(sessionId)) return 'force';
		if (sent === undefined && this.stopFlags.has(sessionId)) return 'graceful';
		return undefined;
	}

	private sendStop(runId: string, request: StopRequest): Promise<void> {
		return request === 'force'
			? this.runService.killRun(runId)
			: this.runService.stopRun(runId);
	}

	async outputForRun(runId: string): Promise<string | undefined> {
		try {
			const result = await this.runService.readOutput(runId);
			return formatOutputSummary(result.output, '');
		} catch {
			return undefined;
		}
	}

	/**
	 * The run's closing assistant message, for handing one step's findings to the next.
	 *
	 * outputForRun is the wrong source for that: it is a byte-aligned tail of the raw transcript,
	 * so a review step forwarded a fragment starting mid-JSON-line — tool envelopes, a truncated
	 * todo list, and the report itself cut off wherever 4000 bytes happened to land. The terminal
	 * agent message is the report, and nothing else.
	 * @param runId
	 * @returns The message, or undefined when the transcript is unreadable or holds none.
	 */
	async agentMessageForRun(runId: string): Promise<string | undefined> {
		try {
			const result = await this.runService.readOutput(runId);
			return formatForwardedAgentMessage(terminalAgentMessage(result.output));
		} catch {
			return undefined;
		}
	}
}
