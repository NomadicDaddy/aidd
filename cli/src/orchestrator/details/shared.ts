import type { AgentEvent } from 'aidd-shared/backends/types';

import { agentTexts } from './own-words.ts';

export function eventTextForClassification(event: AgentEvent): string | undefined {
	if (event.type === 'tool_result') {
		return typeof event.result === 'string' ? event.result : JSON.stringify(event.result);
	}
	if (event.type === 'error') {
		return typeof event.meta === 'string' ? event.meta : JSON.stringify(event.meta ?? '');
	}
	if (event.type === 'assistant_text') return event.chunk;
	return undefined;
}

export function isAskUserQuestionEvent(event: AgentEvent): boolean {
	return event.type === 'tool_call' && /askuserquestion/i.test(event.tool);
}

// Only the native loop has an AskUserQuestion tool. A CLI backend with no such tool asks in prose
// and ends its turn, so isAskUserQuestionEvent never matches and the run records `completed` — a
// real skill run stopped at "Please choose: 1. … 2. … 3." with its deliverable untouched and still
// reported "finished with exit code 0". These patterns are the imperative forms of handing the
// decision back, which an agent that is still working has no reason to write.
const userDecisionRequestPatterns = [
	/\bplease (?:choose|confirm|decide|advise|specify|clarify|pick)\b/i,
	// "let me know which option" hands the decision back; bare "let me know if you want…" is how an
	// agent signs off *after* finishing, and matching it parked completed work as blocked.
	/\b(?:let me know|tell me) which\b/i,
	/\bwhich (?:option|approach|one) (?:would you|do you) (?:prefer|want)\b/i,
	// Not "the log lists it as waiting for your decision", which reports on something else.
	/\bwaiting(?<!\b(?:lists?|listed|shows?|shown)\b[^.\n]{0,120}\bas waiting) (?:on|for) (?:your|a human) (?:decision|input|choice|confirmation)\b/i,
	/\bneed(?:s)? (?:your|a human) (?:decision|input|confirmation|approval) (?:to|before)\b/i,
	// A skill that gates its writes ends by naming the phrase that unblocks it: "Phase 5 requires
	// approval before writing. Reply `apply everything` to approve…". Neither form matched the
	// patterns above, and the run reported `completed` with nothing written.
	// In an app about mail a reply is also a thing that people approve: "the reply", "reply drafts go".
	// Only what plainly speaks of that is left out. In doubt the run stops, since a wrong stop is seen
	// and a missed request is not.
	/\brequires?(?<!(?:^|[.!?:;]\s)[ \t*_>-]*(?:every|each|any|an?)\b[^.\n]{0,80}|\b(?:reply|mail|message)\b[^.\n]{0,40}) approval before\b/im,
	/(?<!\b(?:the|an?|this|that|each|every|any|no|one|held|returned)\s)\breply\b(?!(?:\s+[\w-]+){1,2}\s+(?:needs?|goes|go|is|are|was|were|has|have)\b)[^.\n]{0,80}\bto (?:approve|confirm|proceed|continue)\b/i,
];

/**
 * Whether the agent's closing prose hands a decision back to the operator.
 *
 * Scoped to the trailing assistant-only segment — prose after the final tool event — for the same
 * reason the blocked-verification detector is: a question mid-run is one the agent then answered
 * itself by doing the work, while a question with no tool work after it is where the turn actually
 * stopped. Deliberately narrow; a false positive parks a run that was merely being conversational.
 * A question the agent only quotes, as a review does with an example, is none (own-words.ts).
 */
export function asksUserDecisionInProse(events: AgentEvent[]): boolean {
	let lastToolIndex = -1;
	for (let i = events.length - 1; i >= 0; i--) {
		const type = events[i]?.type;
		if (type === 'tool_call' || type === 'tool_result') {
			lastToolIndex = i;
			break;
		}
	}
	return events.slice(lastToolIndex + 1).some((event) => {
		if (event.type !== 'assistant_text') return false;
		return agentTexts(event.chunk).some(({ own }) =>
			userDecisionRequestPatterns.some((pattern) => pattern.test(own)),
		);
	});
}

export function uniqueOrdered(values: Iterable<string>): string[] {
	return [...new Set(values)];
}
