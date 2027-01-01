import { isAnswerPoint } from 'aidd-shared/runs/sent-rules';

import type { SessionRound } from '../../../api/types.ts';

import { LookNote } from './LookNote.tsx';

/** What a running session works on, in the person's own words. */
export function WorkingNote({ round: { points } }: { round: SessionRound }) {
	const answered = points.some(({ point }) => isAnswerPoint(point));
	return (
		<LookNote
			title={answered ? 'Going on with your answer' : 'Working on your points'}
			tone="teal">
			<p>
				{answered
					? 'When the run has finished, this page asks you to look at the work.'
					: 'When the run has finished, this page asks you about these points only.'}
			</p>
			<ul className="mt-2 list-disc space-y-1.5 pl-5">
				{points.map(({ id, text, title }) => (
					<li className="break-words whitespace-pre-line" key={id}>
						<strong className="text-foreground">{title}</strong>
						{'\n'}
						{text}
					</li>
				))}
			</ul>
		</LookNote>
	);
}
