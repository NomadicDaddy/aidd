import { useState } from 'react';

import { earlierAnswers } from '../../../lib/lookAnswers.ts';
import { titleOfPoint } from '../../../lib/lookPoints.ts';
import { LookNote } from './LookNote.tsx';

const VERDICTS = { good: 'Good', wrong: 'Something is wrong' } as const;

/** What the person said about a version before this one. It is shown, and doesn't count. */
export function EarlierAnswers({ head, sessionId }: { head: string; sessionId: string }) {
	const [{ extra, points }] = useState(() => earlierAnswers(sessionId, head));
	if (points.length === 0 && extra.length === 0) return null;
	return (
		<LookNote title="This work has changed since you last looked." tone="amber">
			<p>What you said about the version before doesn’t count for this one:</p>
			<ul className="mt-2 list-disc space-y-1.5 pl-5">
				{points.map(({ id, text, verdict }, at) => (
					<li className="break-words" key={`${at}:${id}`}>
						{titleOfPoint(id)}{' '}
						<strong className="text-foreground">
							{verdict === null ? 'Not answered' : VERDICTS[verdict]}
							{text === '' ? '' : ':'}
						</strong>{' '}
						{text}
					</li>
				))}
				{extra.map((text, at) => (
					<li className="break-words" key={`${at}:${text}`}>
						<strong className="text-foreground">Another point:</strong> {text}
					</li>
				))}
			</ul>
		</LookNote>
	);
}
