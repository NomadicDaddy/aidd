// "Send back" on a session's page: the points a person wrote go to a new session, which works on in
// the same held copy. Nothing is started, and nothing is changed, unless the hold opens to it.

import type { RunLauncher } from 'aidd-shared/contracts/launcher';

import { type HoldOpening, openHoldTo } from 'aidd-shared/runs/held-open';
import { tooLongToSend } from 'aidd-shared/runs/sent-limit';
import { describePoints, type SentRound } from 'aidd-shared/runs/sent-points';
import { writeSentRound } from 'aidd-shared/runs/sent-points-file';

import type { WebDatabase } from '../../db/client.ts';
import type { SendBackRequest, SessionSending } from '../../types.ts';
import type { LaunchService } from './launchService.ts';
import type { PipelineSessionRow } from './types.ts';

import { HttpError, ProjectBusyError } from '../errors.ts';
import { scrubSecrets } from '../secretScrubber.ts';
import { isActiveSessionStatus } from './helpers.ts';
import { resumedLaunch } from './launchTarget.ts';
import { sessionWork } from './sessionWork.ts';

/** The recipe one round of points runs through. */
export const REWORK_RECIPE = 'rework-after-a-look';

type Refusal = Extract<HoldOpening, { refusal: unknown }>;

/** The hold didn't open, so the session that was to work in it must not start. */
class HoldNotOpened extends Error {
	readonly refusal: Refusal;

	constructor(refusal: Refusal) {
		super(refusal.detail);
		this.refusal = refusal;
	}
}

function refused({ detail, refusal }: Refusal): SessionSending {
	return { detail: scrubSecrets(detail), refusal, sessionId: null };
}

function refusalOf(err: unknown): SessionSending {
	if (err instanceof HoldNotOpened) return refused(err.refusal);
	if (err instanceof ProjectBusyError) return refused({ detail: err.message, refusal: 'busy' });
	throw err;
}

// Hand the hold to the claimed session. The points are kept first: a session the hold is open to
// always finds them.
function opener(
	projectDir: string,
	sent: Pick<SentRound, 'head' | 'heldRun' | 'points' | 'settled'>,
): (sessionId: string) => Promise<void> {
	const { head, heldRun: runId } = sent;
	return async (sessionId) => {
		await writeSentRound(projectDir, {
			...sent,
			at: new Date().toISOString(),
			session: sessionId,
		});
		const opening = await openHoldTo({ head, projectDir, runId, sessionId });
		if ('refusal' in opening) throw new HoldNotOpened(opening);
	};
}

/**
 * Send points back on the version of a session's work that the page showed.
 * @param input The session, what the person wrote, and who sends it.
 * @param input.db The database.
 * @param input.launch What starts the new session.
 * @param input.launcher Who pressed it.
 * @param input.request The version the page showed, and the points.
 * @param input.session The session's row.
 * @returns The session that works on the points, or why none started.
 */
export async function sendSessionBack(input: {
	db: WebDatabase;
	launch: Pick<LaunchService, 'launchRecipe'>;
	launcher: RunLauncher;
	request: SendBackRequest;
	session: PipelineSessionRow;
}): Promise<SessionSending> {
	const { db, launch, launcher, request, session } = input;
	const { head, settled } = request;
	const { projectPath } = session;
	if (tooLongToSend(request.points.map(({ text }) => text)))
		throw new HttpError('These points are too long to send together', 413);
	if (isActiveSessionStatus(session.status))
		return refused({ detail: 'the session is still going', refusal: 'session-open' });
	const work = await sessionWork(db, session);
	if (work === undefined) throw new HttpError('This session holds no work to send back', 409);
	if (work.landedAt !== null)
		return refused({ detail: 'the work has already landed', refusal: 'landed' });
	const points = request.points.map((point, index) => ({ ...point, id: String(index + 1) }));
	const beforeStart = opener(projectPath, { head, heldRun: work.pin.runId, points, settled });
	try {
		const { id } = await launch.launchRecipe({
			beforeStart,
			hold: true,
			initiator: 'operator',
			launcher,
			launchTarget: resumedLaunch(session).launchTarget,
			parameters: { points: describePoints(points) },
			projectDir: projectPath,
			recipeId: REWORK_RECIPE,
		});
		return { detail: '', refusal: null, sessionId: id };
	} catch (err) {
		return refusalOf(err);
	}
}
