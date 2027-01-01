// The points of a second look: what the person sent back, and only what the review says is new
// beside it. What they found good before isn't asked again.

import type { PipelineSessionLook, SessionRound } from '../api/types.ts';

import { type LookPoint, lookPoints } from './lookPoints.ts';

const PICTURE = /\.(?:gif|jpe?g|png|webp)$/iu;

/** Names a point over several versions. The review may word a criterion's title anew, so that is left
 * out; and a criterion that has become a fault since is another point. */
export function settledName({ fault, id }: LookPoint): string {
	const [kind, record, number] = id.split(':');
	const name = kind === 'criterion' ? `${kind}:${record}:${number}` : id;
	return fault ? `fault:${name}` : name;
}

function sentAgain(look: PipelineSessionLook, { points }: SessionRound): LookPoint[] {
	const answers = new Map(look.list?.answers.map((answer) => [answer.id, answer]));
	return points.map(({ id, point, text: written, title }) => {
		const { changed, evidence = [], reason } = answers.get(id) ?? {};
		const told =
			changed === undefined ? reason && `Not changed: ${reason}` : `Changed: ${changed}`;
		return {
			fault: changed === undefined,
			id: point,
			kind: 'You sent this back',
			pictures: evidence.filter((path) => PICTURE.test(path)),
			text: told ?? 'The review doesn’t say what became of it.',
			title,
			written,
		};
	});
}

/** What a person judges: every point in a first look, and in a later one what was sent back. */
export function pointsToJudge(look: PipelineSessionLook, round?: SessionRound): LookPoint[] {
	const all = lookPoints(look);
	if (round === undefined) return all;
	const sent = sentAgain(look, round);
	const asked = new Set([...round.settled, ...sent.map(settledName)]);
	const sentIds = new Set(sent.map(({ id }) => id));
	const rest = all.filter(
		(point) =>
			point.toSee !== true &&
			point.id !== 'whole-work' &&
			!sentIds.has(point.id) &&
			!asked.has(settledName(point)),
	);
	return [...sent, ...rest];
}
