import type { PipelineSessionLook, PipelineSessionRecord } from '../api/types.ts';
import type { Tone } from './tones.ts';

/** Where a session's work stands for the person who looks at it. */
export interface LookState {
	/** False when there is nothing to judge: it has landed, or a question comes first. */
	asks: boolean;
	label: string;
	/** What happened, when the work isn't simply ready. */
	note?: { text: string; title: string };
	tone: Tone;
}

const ENDED_SHORT = new Set(['completed_with_failures', 'failed', 'stopped']);

function stepsDone({ completedTopLevelSteps, totalSteps }: PipelineSessionRecord): string {
	return `${completedTopLevelSteps} of ${totalSteps} ${totalSteps === 1 ? 'step is' : 'steps are'} done.`;
}

/** Landed, waiting for an answer, stopped halfway, or ready. */
export function lookState(
	{ landedAt }: Pick<PipelineSessionLook, 'landedAt'>,
	session: PipelineSessionRecord,
): LookState {
	if (landedAt !== null) return { asks: false, label: 'Landed', tone: 'emerald' };
	const { outcome } = session;
	if (outcome?.kind === 'waits_for_decision')
		return {
			asks: false,
			label: 'Needs your answer',
			note: { text: outcome.reason, title: 'A question comes before the look.' },
			tone: 'amber',
		};
	if (outcome !== null && ENDED_SHORT.has(outcome.kind))
		return {
			asks: true,
			label: 'Stopped halfway',
			note: {
				text: `${outcome.reason} ${stepsDone(session)} What was built until then is below.`,
				title: 'This work isn’t finished.',
			},
			tone: 'amber',
		};
	return { asks: true, label: 'Ready for your look', tone: 'amber' };
}
