// When held work can land from its page, and what has to be said before and after.

import type { PipelineSessionLook, SessionLanding } from '../api/types.ts';
import type { LookPoint } from './lookPoints.ts';
import type { LookState } from './lookState.ts';

import { isAnswered, type LookAnswers, progressLine } from './lookAnswers.ts';

export interface LandBarStand {
	/** Why "Land it" is off for now, or nothing when it can be pressed. */
	blocked: string | undefined;
	/** Every point is good, so landing is what comes next. */
	filled: boolean;
	line: string;
	/** Whether "Land it" is there at all. */
	offered: boolean;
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
			text: 'Only one piece of work can land at a time. You can already judge; landing is possible as soon as that run ends.',
			title: `Another run is working in ${projectName}.`,
		};
	return undefined;
}

/** Something is chosen as wrong or written as a point, so the work isn't fine as it is. */
function hasPoint({ extra, points }: LookAnswers): boolean {
	return (
		extra.some((text) => text.trim() !== '') ||
		Object.values(points).some(({ verdict }) => verdict === 'wrong')
	);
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
	if (points.length === 0 && !hasPoint(answers)) return 'Nothing left to look at';
	return progressLine(
		answers,
		points.map(({ id }) => id),
	);
}

/** What the bar at the bottom says and offers; nothing once landed, or while a question comes first. */
export function landBar(input: {
	answers: LookAnswers;
	look: PipelineSessionLook;
	points: readonly LookPoint[];
	projectName: string;
	state: LookState;
}): LandBarStand | undefined {
	const { answers, look, points, projectName, state } = input;
	if (!state.asks && !state.landable) return undefined;
	const offered = state.landable && !hasPoint(answers);
	return {
		blocked: offered ? landingObstacle(look, projectName)?.short : undefined,
		filled: state.note === undefined && unjudged(answers, points) === 0,
		line: lineOf(answers, points, state),
		offered,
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
	if (records.length === 0) return undefined;
	const names = records.map(({ title }) => `“${title}”`).join(', ');
	return records.length === 1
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
