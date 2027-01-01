import type { AgentEvent } from 'aidd-shared/backends/types';
import type { AiddStore } from 'aidd-shared/metadata/store';
import type { SelectedWork } from 'aidd-shared/modes/types';

import {
	type Feature,
	type GateBlockingContext,
	heldForReview,
	PARKED_FEATURE_STATUSES,
	parkWaitsOn,
} from 'aidd-shared/metadata/features';
import { readFeatureIfPresent } from 'aidd-shared/metadata/store/read-optional';
import { withoutQuestion } from 'aidd-shared/runs/run-question';

import { agentTexts } from '../../orchestrator/details/own-words.ts';
import { admitsSkippedVerification } from './verification.ts';

/** The selected feature's status as of work selection, read from the Feature that coding mode's
 * selectWork attaches as SelectedWork.data. This is the only record of what the feature looked like
 * before the agent touched it, and the park signal below is a transition, not a state. */
export function featureStatusAtSelection(work: SelectedWork | undefined): string | undefined {
	if (work?.kind !== 'feature' || typeof work.data !== 'object' || work.data === null) {
		return undefined;
	}
	const status = (work.data as { status?: unknown }).status;
	return typeof status === 'string' ? status : undefined;
}

/** The agent's last word as it wrote it: its explanation of what could not be done. Empty when it
 * said nothing. */
function trailingAgentExplanation(events: AgentEvent[]): string {
	for (let i = events.length - 1; i >= 0; i--) {
		const event = events[i];
		if (event?.type === 'assistant_text' && event.chunk.trim()) return event.chunk;
	}
	return '';
}

// An honest park's phrasing is wider than the admissions that reject a completion claim, and here
// it only sorts a park that already happened, so a looser pattern is safe.
const blockedCheck =
	/\b(?:verification|browser check|live check|agent-browser)\b[^.;\n]{0,60}\b(?:blocked|unavailable|unreachable|impossible|not possible|not available|could not|cannot)\b/i;

function onOneLine(text: string): string {
	return text.trim().replace(/\s+/g, ' ');
}

/** Words the agent only quotes name no check. They are left out first, while the line breaks that
 * mark a code block or a block quote still stand. */
function statesBlockedCheck(explanation: string): boolean {
	return agentTexts(explanation).some(({ own }) => {
		const words = onOneLine(own);
		return blockedCheck.test(words) || admitsSkippedVerification(words) !== null;
	});
}

const outputExcerptLimit = 500;

type SelfParkKind = 'blocked-verification' | 'blocked-work' | 'decision';

const selfParkWords: Readonly<Record<SelfParkKind, { cause: string; reason: string }>> = {
	'blocked-verification': {
		cause: 'live verification blocked',
		reason: 'verification_blocked_self_parked',
	},
	'blocked-work': {
		cause: 'the agent could not finish it by itself',
		reason: 'work_blocked_self_parked',
	},
	decision: { cause: 'left for a person to decide', reason: 'decision_needed_self_parked' },
};

function selfParkKind(status: string | undefined, explanation: string): SelfParkKind {
	// Never sorted by its words: a check left waiting for a decision is a smaller fault than a question
	// filed away as a condition.
	if (status === 'waiting_approval') return 'decision';
	return statesBlockedCheck(explanation) ? 'blocked-verification' : 'blocked-work';
}

function selfParkContext(
	kind: SelfParkKind,
	explanation: string,
	parkedAt: string,
): GateBlockingContext {
	const { reason } = selfParkWords[kind];
	return {
		commands: [],
		...(kind === 'decision' ? {} : { kind, waitsOn: parkWaitsOn(kind) }),
		outcomeStatus: reason,
		outputExcerpt:
			onOneLine(withoutQuestion(explanation)).slice(0, outputExcerptLimit) ||
			'Agent parked the feature without a stated reason.',
		parkedAt,
		reason,
	};
}

/** Whether the record, actionable when the run selected it, now carries a park an agent can make. */
function isAgentPark(feature: Feature, statusAtSelection: string | undefined): boolean {
	// Unknown prior status means no provable transition, so fail closed and report none.
	if (statusAtSelection === undefined || PARKED_FEATURE_STATUSES.has(statusAtSelection)) {
		return false;
	}
	if (feature.status !== 'blocked' && feature.status !== 'waiting_approval') return false;
	return feature.passes !== true && heldForReview(feature) === undefined;
}

/**
 * The honest counterpart to parkBlockedVerificationFeature: the agent parked the selected feature
 * itself and (per the result contract's "do not emit the marker for blocked work") emitted no
 * AIDD_RESULT. Without this, that iteration is indistinguishable from an agent that simply did
 * nothing and lands on missing_aidd_result / exit 73 — punishing the honest park harder than the
 * dishonest claim, which parks cleanly and lets the run continue.
 *
 * The signal is the TRANSITION into blocked or waiting_approval during this iteration, not the end
 * state. Reading the end state alone was wrong: `--feature <id>` re-dispatches an already-parked
 * feature, so "it is parked now" says nothing about what this iteration did, and a run that merely
 * re-examined parked work would launder itself into a park. Requiring an actionable status at
 * selection also means a no-op iteration cannot qualify — it leaves the status untouched.
 *
 * The agent's prose never decides whether there was a park, and never changes the status it set. It
 * only tells a blocked check from other blocked work, for the kind and waitsOn a `blocked` record
 * requires.
 *
 * Records the blockingContext the decision queue reads. A fresh park always overwrites an older
 * one: keeping the previous context left the queue describing a stale blocker — a real run parked
 * for "localhost:3000 refused the DevTools connection", then a later run reproduced the failure
 * properly and parked for "CLS reproduced but no LayoutShift event captured", and the queue still
 * showed the first, a wrong-port problem that no longer existed. The context must describe the park
 * it belongs to. The one exception is a record held for review: its context pins the branch that
 * holds finished work, and no agent writes that.
 *
 * @param store The metadata store.
 * @param featureId The record the run selected.
 * @param statusAtSelection Its status when the run selected it.
 * @param events The iteration's events; the last assistant text is the agent's explanation.
 * @returns Why it is parked, in a few words for the run summary, or undefined when this iteration made none.
 */
export async function recordVerificationSelfPark(
	store: AiddStore,
	featureId: string,
	statusAtSelection: string | undefined,
	events: AgentEvent[],
): Promise<string | undefined> {
	const feature = await readFeatureIfPresent(store, featureId);
	// Deleted mid-iteration by a concurrent run: no record, so no provable transition into a park.
	if (feature === undefined || !isAgentPark(feature, statusAtSelection)) return undefined;

	const explanation = trailingAgentExplanation(events);
	const kind = selfParkKind(feature.status, explanation);
	const parkedAt = new Date().toISOString();
	await store.writeFeature({
		...feature,
		blockingContext: selfParkContext(kind, explanation, parkedAt),
		updatedAt: parkedAt,
	});
	return selfParkWords[kind].cause;
}
