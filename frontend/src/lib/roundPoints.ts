// The points of a second look: what the person sent back, and only what the review says is new
// beside it. What they found good before isn't asked again.

import { isAnswerPoint } from 'aidd-shared/runs/sent-rules';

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

/** What became of a point. An answer needs no word of the review: the work that followed shows it. */
function becameOf(
	{ changed, reason }: { changed?: string | undefined; reason?: string | undefined },
	{ decided, reviewed }: { decided: boolean; reviewed: boolean },
): string {
	if (changed !== undefined) return `Changed: ${changed}`;
	if (reason) return `Not changed: ${reason}`;
	if (decided) return '';
	return reviewed
		? 'The review doesn’t say what became of it.'
		: 'The run stopped before it could say what became of this.';
}

function sentAgain(look: PipelineSessionLook, { points }: SessionRound): LookPoint[] {
	const answers = new Map(look.list?.answers.map((answer) => [answer.id, answer]));
	return points.map(({ id, point, text: written, title }) => {
		const answer = answers.get(id);
		const evidence = answer?.evidence ?? [];
		const decided = isAnswerPoint(point);
		const pictures = evidence.filter((path) => PICTURE.test(path));
		const logs = evidence.filter((path) => !PICTURE.test(path));
		return {
			fault: answer?.changed === undefined && !decided,
			id: point,
			kind: decided ? 'You answered this' : 'You sent this back',
			logs,
			pictures,
			text: becameOf(answer ?? {}, { decided, reviewed: look.list !== null }),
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
	// After an answer the task was finished, and nobody has looked at it yet.
	const first = round.points.some(({ point }) => isAnswerPoint(point));
	const rest = all.filter(
		(point) =>
			(first || (point.toSee !== true && point.id !== 'whole-work')) &&
			!sentIds.has(point.id) &&
			!asked.has(settledName(point)),
	);
	return [...sent, ...rest];
}
