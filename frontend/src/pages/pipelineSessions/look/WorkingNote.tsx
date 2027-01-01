import type { SessionRound } from '../../../api/types.ts';

import { LookNote } from './LookNote.tsx';

/** What a running session works on, in the person's own words. */
export function WorkingNote({ round: { points } }: { round: SessionRound }) {
	return (
		<LookNote title="Working on your points" tone="teal">
			<p>When the run has finished, this page asks you about these points only.</p>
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
