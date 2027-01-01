// What "Send back" takes along from the page, and what is said when it couldn't.

import type { SendBackRequest, SessionRound, SessionSending } from '../api/types.ts';
import type { LookAnswers } from './lookAnswers.ts';
import type { LookPoint } from './lookPoints.ts';

import { settledName } from './roundPoints.ts';

const written = (text: string): boolean => text.trim() !== '';

/** The points in the person's own words, each under a name no other point has. */
function ownPoints(
	extra: readonly string[],
	taken: ReadonlySet<string>,
): SendBackRequest['points'] {
	let number = 0;
	return extra.filter(written).map((text) => {
		do number += 1;
		while (taken.has(`extra:${number}`));
		return { point: `extra:${number}`, text, title: 'Another point' };
	});
}

/** Everything to send: the points with a text, and the names of what is good by now. */
export function toSend(
	{ extra, points: answers }: LookAnswers,
	points: readonly LookPoint[],
	round?: SessionRound,
): Pick<SendBackRequest, 'points' | 'settled'> {
	const wrong = points.flatMap(({ id, title }) => {
		const { text = '', verdict } = answers[id] ?? {};
		return verdict === 'wrong' && written(text) ? [{ point: id, text, title }] : [];
	});
	const good = points.filter(({ id }) => answers[id]?.verdict === 'good').map(settledName);
	const taken = new Set(points.map(({ id }) => id));
	return {
		points: [...wrong, ...ownPoints(extra, taken)],
		settled: [...new Set([...(round?.settled ?? []), ...good])],
	};
}

const REFUSALS: Record<NonNullable<SessionSending['refusal']>, (projectName: string) => string> = {
	busy: (name) => `Another run is working in ${name}. Try again when it has ended.`,
	failed: () => 'aidd couldn’t open the separate copy for another run.',
	landed: () => 'This work has landed already, or its landing has begun.',
	question: () => 'A run asks something first. Load the page again to see it.',
	'session-open': () => 'A run still has this work.',
	'unfinished-publication': () =>
		'Saving this work’s tasks was cut short, and one of them has been changed since. Somebody has to decide which version counts.',
	unsaved: () => 'The separate copy has changes that weren’t saved.',
	'work-moved': () =>
		'This work has changed since the page was loaded. The page now shows the new version, and what you wrote about the one before stands at the top.',
};

/** Why nothing was sent, in plain words; nothing when it was. */
export function sendRefusal({ refusal }: SessionSending, projectName: string): string | undefined {
	return refusal === null ? undefined : REFUSALS[refusal](projectName);
}
