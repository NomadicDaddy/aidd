import type { PipelineSessionLook, PipelineSessionRecord, SessionRound } from '../api/types.ts';
import type { Question } from './question.ts';
import type { Tone } from './tones.ts';

import { pointsToJudge } from './roundPoints.ts';

/** Where a session's work stands for the person who looks at it. */
export interface LookState {
	/** False when there is nothing to judge: it has landed, or a question comes first. */
	asks: boolean;
	label: string;
	/** False while a question waits, or while the copy holds changes that landing would leave out. */
	landable: boolean;
	/** What happened, when the work isn't simply ready. */
	note?: { text: string; title: string };
	/** What has to be answered before anything else. */
	question?: Question;
	tone: Tone;
}

const ENDED_SHORT = new Set(['completed_with_failures', 'failed', 'stopped']);

function endedShort({
	completedTopLevelSteps: done,
	outcome,
	totalSteps: total,
}: PipelineSessionRecord): LookState['note'] {
	if (outcome === null || !ENDED_SHORT.has(outcome.kind)) return undefined;
	const reason = outcome.reason.replace(/^Stopped/u, 'The run stopped');
	const count = done < total ? ` ${done} of ${total} steps are done.` : '';
	return {
		text: `${reason}${count} What was built until then is below.`,
		title: 'This work isn’t finished.',
	};
}

function readyState({ behind, busy, destination }: PipelineSessionLook): LookState {
	const stuck = behind || busy || destination === null;
	return {
		asks: true,
		label: stuck ? 'Can’t land yet' : 'Ready for your look',
		landable: true,
		tone: 'amber',
	};
}

/** How a session stands while its run waits for an answer. */
export const NEEDS_ANSWER = { label: 'Needs your answer', tone: 'amber' } as const;

function waitingState({ question }: PipelineSessionLook, reason: string): LookState {
	return {
		...NEEDS_ANSWER,
		asks: false,
		landable: false,
		question: question ?? { choices: [], question: reason },
	};
}

/** Landed, waiting for an answer, stopped halfway, or ready. */
export function lookState(
	look: PipelineSessionLook,
	session: PipelineSessionRecord,
	round?: SessionRound,
): LookState {
	if (look.landedAt !== null)
		return { asks: false, label: 'Landed', landable: false, tone: 'emerald' };
	const { outcome } = session;
	if (outcome?.kind === 'waits_for_decision') return waitingState(look, outcome.reason);
	const note = endedShort(session);
	const saved = look.unsaved.length === 0;
	if (note !== undefined || !saved)
		return {
			// Work that isn't finished is never "nothing here needs your eyes".
			asks: pointsToJudge(look, round).length > 0,
			label: 'Stopped halfway',
			landable: saved,
			...(note === undefined ? {} : { note }),
			tone: 'amber',
		};
	return readyState(look);
}
