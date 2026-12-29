import type { WebRunOutcome } from 'aidd-shared/runs/execution-status';

import { sessionOutcomePresentation } from 'aidd-shared/pipeline/sessionOutcomeLabels';
import { executionStatusPresentation } from 'aidd-shared/runs/outcome';

import type { PipelineSessionRecord } from '../api/types.ts';
import type { Tone } from './tones.ts';

import { sessionDisplayStatus } from './pipelineSessionStatus.ts';

type SessionFields = Pick<
	PipelineSessionRecord,
	'errorMessage' | 'outcome' | 'ownStepFailures' | 'status'
>;

/** A session's badge: the words of its outcome, or its status while it runs, failed or stopped. */
export function sessionBadge(session: SessionFields): WebRunOutcome {
	const kind = session.outcome?.kind;
	switch (kind) {
		case 'done':
		case 'no_work':
		case 'ready_for_review':
		case 'waits_for_decision':
			return sessionOutcomePresentation[kind];
		default:
			return executionStatusPresentation[sessionDisplayStatus(session)];
	}
}

export interface SessionExplanation {
	/** True when it explains something that went wrong, which is shown with the failure mark. */
	failure: boolean;
	text: string;
	tone: Tone;
}

// The outcome's sentence starts with the error's first line. What a longer error adds, such as where
// a failed session's branch stands, follows it.
function withRestOfError(reason: string, errorMessage: null | string): string {
	const rest = (errorMessage ?? '')
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line !== '' && !reason.includes(line));
	return [reason, ...rest].join(' ');
}

/**
 * The sentence under a session's badge: what its outcome is about, or a running session's error.
 * @param session The session to explain.
 * @returns The sentence with its tone, or null when there is nothing to say.
 */
export function sessionExplanation(session: SessionFields): null | SessionExplanation {
	const { errorMessage, outcome } = session;
	if (outcome === null)
		return errorMessage === null ? null : { failure: true, text: errorMessage, tone: 'red' };
	const { tone } = sessionBadge(session);
	switch (outcome.kind) {
		case 'completed_with_failures':
		case 'failed':
			return { failure: true, text: withRestOfError(outcome.reason, errorMessage), tone };
		case 'stopped':
			return { failure: session.ownStepFailures > 0, text: outcome.reason, tone };
		default:
			return { failure: false, text: outcome.reason, tone };
	}
}
