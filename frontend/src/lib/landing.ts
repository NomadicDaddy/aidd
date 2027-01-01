// When held work can land from its page, and what has to be said before and after.

import { stillTold, tooLongToSend } from 'aidd-shared/runs/sent-rules';

import type { PipelineSessionLook, SessionLanding, SessionRound } from '../api/types.ts';
import type { LookPoint } from './lookPoints.ts';
import type { LookState } from './lookState.ts';

import { isAnswered, type LookAnswers, progressLine } from './lookAnswers.ts';
import { type Question, questionPoint } from './question.ts';
import { toSend } from './sending.ts';

export interface LandBarStand {
	/** Why the button is off for now, or nothing when it can be pressed. */
	blocked: string | undefined;
	/** Every point is good, so landing is what comes next. */
	filled: boolean;
	line: string;
	/** Whether "Land it" is there at all. */
	offered: boolean;
	/** The one point is the answer a run waits for. */
	question: boolean;
	/** How many points there are to send back, which then comes before landing. */
	toSend: number;
}

interface BarInput {
	answers: LookAnswers;
	look: PipelineSessionLook;
	points: readonly LookPoint[];
	projectName: string;
	/** What the session was sent when it began. */
	round?: SessionRound | undefined;
	state: LookState;
}

/** Why nothing can land in the project as it stands, by itself or until somebody acts. */
export function landingObstacle(
	{ behind, busy, destination, landedAt }: PipelineSessionLook,
	projectName: string,
): { short: string; text: string; title: string } | undefined {
	if (landedAt !== null) return undefined;
	if (destination === null)
		return {
			short: 'No branch to land on',
			text: 'Somebody has to check one out in the project’s folder first.',
			title: `${projectName} has no branch checked out, so nothing can land there.`,
		};
	if (behind)
		return {
			short: 'It has to be brought up to date first',
			text: 'An agent has to bring it up to date and test it again before it can land. Your answers below stay.',
			title: `${projectName} has changed since this work was built.`,
		};
	if (busy)
		return {
			short: 'Landing waits for the other run',
			text: 'You can already judge. Landing, or sending points back, is possible as soon as that run ends.',
			title: `Another run is working in ${projectName}.`,
		};
	return undefined;
}

/** What is chosen as wrong or written as a point, so the work isn't fine as it is. */
function pointCount({ extra, points }: LookAnswers, shown: readonly LookPoint[]): number {
	const wrong = shown.filter(({ id }) => points[id]?.verdict === 'wrong');
	return wrong.length + extra.filter((text) => text.trim() !== '').length;
}

/** Why points can't be sent just now. A project that has moved on is no reason: the run goes on in
 * the separate copy. */
function sendObstacle(
	answers: LookAnswers,
	points: readonly LookPoint[],
	{ busy }: Pick<PipelineSessionLook, 'busy'>,
	told: SessionRound['points'],
): string | undefined {
	const wrong = points
		.flatMap(({ id }) => answers.points[id] ?? [])
		.filter(({ verdict }) => verdict === 'wrong')
		.map(({ text }) => text);
	if (wrong.some((text) => text.trim() === '')) return 'An empty field can’t be sent';
	if (tooLongToSend([...toSend(answers, points).points, ...told]))
		return 'This is too much text for one round; please shorten it';
	return busy ? 'Sending waits for the other run' : undefined;
}

/** How many points nobody has judged yet. */
export function unjudged(answers: LookAnswers, points: readonly LookPoint[]): number {
	return points.filter(({ id }) => !isAnswered(answers, id)).length;
}

function lineOf(
	answers: LookAnswers,
	points: readonly LookPoint[],
	{ asks, note }: LookState,
): string {
	if (!asks) return note?.title ?? '';
	if (points.length === 0 && pointCount(answers, points) === 0) return 'Nothing left to look at';
	return progressLine(
		answers,
		points.map(({ id }) => id),
	);
}

function barObstacle(
	{ answers, look, points, projectName }: BarInput,
	count: number,
): string | undefined {
	return count > 0
		? sendObstacle(answers, points, look, [])
		: landingObstacle(look, projectName)?.short;
}

/** What goes along with the answer: the points the run was working on when it stopped to ask. */
function toldBefore({ question }: Question, round?: SessionRound): SessionRound['points'] {
	return stillTold(round?.points ?? [], question);
}

/** What the bar says while a run waits for its answer, whether or not it holds work already. */
export function questionBar(
	answers: LookAnswers,
	question: Question,
	look: Pick<PipelineSessionLook, 'busy' | 'unsaved'>,
	round?: SessionRound,
): LandBarStand {
	const points = [questionPoint(question)];
	const todo = question.choices.length > 0 ? 'Choose one or write your own' : 'Write your answer';
	const count = pointCount(answers, points);
	const unsaved = look.unsaved.length > 0;
	const obstacle = unsaved
		? 'The unsaved changes come first'
		: sendObstacle(answers, points, look, toldBefore(question, round));
	const ready = count > 0 && obstacle === undefined;
	return {
		blocked: obstacle ?? (ready ? undefined : todo),
		filled: false,
		line: ready ? 'Your answer is ready to send' : 'Waiting for your answer',
		offered: false,
		question: true,
		toSend: count,
	};
}

/** What the bar at the bottom says and offers; nothing once landed. */
export function landBar(input: BarInput): LandBarStand | undefined {
	const { answers, look, round, state } = input;
	return state.question === undefined
		? lookBar(input)
		: questionBar(answers, state.question, look, round);
}

function lookBar(input: BarInput): LandBarStand | undefined {
	const { answers, points, state } = input;
	const { asks, landable, note } = state;
	if (!asks && !landable) return undefined;
	const count = landable ? pointCount(answers, points) : 0;
	return {
		blocked: landable ? barObstacle(input, count) : undefined,
		filled: note === undefined && unjudged(answers, points) === 0,
		line: lineOf(answers, points, state),
		offered: landable && count === 0,
		question: false,
		toSend: count,
	};
}

/** The criteria the review calls not met, whatever the person said about them. */
export function unmetTitles({ list }: PipelineSessionLook): string[] {
	return (list?.criteria ?? [])
		.filter(({ result }) => result === 'not-met')
		.map(({ title }) => title);
}

/** What landing does to the tasks, for the question before it. */
export function taskLine({ records }: PipelineSessionLook): string | undefined {
	const closing = records.filter(({ closes }) => closes);
	if (closing.length === 0) return undefined;
	const names = closing.map(({ title }) => `“${title}”`).join(', ');
	return closing.length === 1
		? `The task ${names} is closed.`
		: `These tasks are closed: ${names}.`;
}

const REFUSALS: Record<NonNullable<SessionLanding['refusal']>, (projectName: string) => string> = {
	busy: (name) => `Another run was working in ${name}. Try again when it has ended.`,
	'checkout-dirty': (name) =>
		`${name}’s folder has changes nobody has committed. Commit them or put them aside, then try again.`,
	detached: (name) => `${name} has no branch checked out.`,
	failed: () => 'aidd couldn’t land it.',
	'project-moved': (name) =>
		`${name} has changed since this page was loaded. The page now shows how the work stands towards it.`,
	question: () => 'A question has to be answered first.',
	'session-open': () => 'The run isn’t over yet.',
	'unfinished-publication': () =>
		'Saving this work’s tasks was cut short, and one of them has been changed since. Somebody has to decide which version counts.',
	unsaved: () => 'The separate copy has changes that weren’t saved.',
	'work-moved': () =>
		'This work has changed since the page was loaded. The page now shows the new version; what you said about the one before doesn’t count for it.',
};
/** Refusals whose own words from aidd say what to do. */
const TELLS_MORE: ReadonlySet<SessionLanding['refusal']> = new Set([
	'failed',
	'unfinished-publication',
]);

/** Why nothing landed, in plain words, with aidd's own where they add something. */
export function refusalText(
	{ detail, refusal }: SessionLanding,
	projectName: string,
): { detail?: string; text: string } | undefined {
	if (refusal === null) return undefined;
	const text = REFUSALS[refusal](projectName);
	return TELLS_MORE.has(refusal) && detail !== '' ? { detail, text } : { text };
}
