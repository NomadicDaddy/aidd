import type { PipelineSessionLook, PipelineSessionRecord, SessionRound } from '../api/types.ts';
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

/** Landed, waiting for an answer, stopped halfway, or ready. */
export function lookState(
	look: PipelineSessionLook,
	session: PipelineSessionRecord,
	round?: SessionRound,
): LookState {
	if (look.landedAt !== null)
		return { asks: false, label: 'Landed', landable: false, tone: 'emerald' };
	const { outcome } = session;
	if (outcome?.kind === 'waits_for_decision')
		return {
			asks: false,
			label: 'Needs your answer',
			landable: false,
			note: { text: outcome.reason, title: 'A question comes before the look.' },
			tone: 'amber',
		};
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
