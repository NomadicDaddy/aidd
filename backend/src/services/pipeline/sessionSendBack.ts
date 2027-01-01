// "Send back" on a session's page: the points a person wrote go to a new session, which works on in
// the same held copy. Nothing is started, and nothing is changed, unless the hold opens to it.

import type { RunLauncher } from 'aidd-shared/contracts/launcher';
import type { SentPoint, SentRound } from 'aidd-shared/runs/sent-points';

import { openHoldTo } from 'aidd-shared/runs/held-open';
import { markRunAnswered } from 'aidd-shared/runs/run-question';
import { readAnswerRound, readSentRound, writeSentRound } from 'aidd-shared/runs/sent-points-file';
import {
	describePoints,
	QUESTION_POINT,
	stillTold,
	tooLongToSend,
} from 'aidd-shared/runs/sent-rules';

import type { WebDatabase } from '../../db/client.ts';
import type { SendBackRequest, SessionSending } from '../../types.ts';
import type { LaunchService } from './launchService.ts';
import type { PipelineSessionRow } from './types.ts';

import { HttpError, ProjectBusyError } from '../errors.ts';
import { scrubSecrets } from '../secretScrubber.ts';
import { heldTask } from './heldTasks.ts';
import { isActiveSessionStatus } from './helpers.ts';
import { resumedLaunch } from './launchTarget.ts';
import { openQuestion } from './openQuestion.ts';
import { markAnswered, sessionQuestion, stoppedRuns } from './sessionQuestion.ts';
import { REWORK_RECIPE, sessionWork, type SessionWork, workedOn } from './sessionWork.ts';
import { continuedElsewhere } from './workContinuation.ts';

interface Refusal {
	detail: string;
	refusal: NonNullable<SessionSending['refusal']>;
}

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

// Keep what the claimed session is told, and hand it the hold when there is one. The points are kept
// first: a session the hold is open to always finds them. Without a hold, only the note on the run
// that asked leads to the new session, so it stands before anything starts.
function opener(
	{ db, request: { head, settled }, session }: SendInput,
	{ heldRun, points, tasks, title }: Round,
): (sessionId: string) => Promise<void> {
	const projectDir = session.projectPath;
	return async (sessionId) => {
		const at = new Date().toISOString();
		const sent = {
			at,
			heldRun,
			points,
			session: sessionId,
			settled,
			...(title === undefined ? {} : { title }),
		};
		if (tasks !== undefined) {
			await writeSentRound(projectDir, { ...sent, tasks });
			const own = await stoppedRuns(db, session.id);
			for (const run of new Set([heldRun, ...own.map(({ id }) => id)]))
				await markRunAnswered(projectDir, run, sessionId);
			return;
		}
		if (head === null)
			throw new HoldNotOpened({
				detail: 'the page showed no held work, and there is some now',
				refusal: 'work-moved',
			});
		await writeSentRound(projectDir, { ...sent, head });
		const opening = await openHoldTo({ head, projectDir, runId: heldRun, sessionId });
		if ('refusal' in opening) throw new HoldNotOpened(opening);
	};
}

// What the recipe is told. Without held work, its steps can't tell which task the answer is for.
function told({ points, tasks }: Round): string {
	const text = describePoints(points);
	if (tasks === undefined) return text;
	const names = tasks.map((id) => `\`${id}\``).join(', ');
	return `${text}\n\nNothing has been built yet. The question came up at: ${names}.`;
}

// What a round was told, for the next one. An earlier answer keeps its words under a name of its own,
// since it is a decision too.
function earlierPoints(
	round: SentRound | undefined,
	session: string,
	question: string,
): Omit<SentPoint, 'id'>[] {
	return stillTold(round?.points ?? [], question).map(({ point, text, title }) => ({
		point: point === QUESTION_POINT ? `${QUESTION_POINT}:${session}` : point,
		text,
		title,
	}));
}

// The points a round was still working on when it stopped to ask: they go on with the answer.
async function unfinishedPoints(
	{ id, projectPath }: PipelineSessionRow,
	{ pin }: SessionWork,
	question: string,
): Promise<Omit<SentPoint, 'id'>[]> {
	const sent = workedOn(pin, id)
		? await readSentRound(projectPath, { heldRun: pin.runId, session: id })
		: await readAnswerRound(projectPath, id);
	return earlierPoints(sent, id, question);
}

function numbered(points: readonly Omit<SentPoint, 'id'>[]): SentPoint[] {
	if (tooLongToSend(points))
		throw new HttpError('These points are too long to send together', 413);
	return points.map((point, index) => ({ ...point, id: String(index + 1) }));
}

interface Round {
	/** The session waited with a question, and this answers it. */
	answers: boolean;
	heldRun: string;
	points: SentPoint[];
	/** The tasks to go on with, when nothing was built for them yet. */
	tasks?: string[];
	/** The title of the one task it is about. */
	title: string | undefined;
}

// An answer although nothing is held. A session that got one before and came to nothing gives way to
// this one, with everything else it was told.
async function answerRound(
	db: WebDatabase,
	session: PipelineSessionRow,
	{ points: sent }: SendBackRequest,
): Promise<Refusal | Round> {
	const open = await openQuestion(db, session);
	if (open === undefined) throw new HttpError('This session holds no work to send back', 409);
	const { question, records: tasks, round, run: heldRun } = open;
	if (question === null)
		return { detail: 'another session goes on with the answer', refusal: 'session-open' };
	const answer = sent.filter(({ point }) => point === QUESTION_POINT);
	if (answer.length === 0) return { detail: question.question, refusal: 'question' };
	const before = earlierPoints(round, session.id, question.question);
	const title = open.tasks.length === 1 ? open.tasks[0] : undefined;
	return { answers: true, heldRun, points: numbered([...answer, ...before]), tasks, title };
}

// What goes to the new session from held work. While a question waits, only its answer is taken: the
// run has to know that first, and nobody has been asked to look at the rest yet.
async function heldRound(
	db: WebDatabase,
	session: PipelineSessionRow,
	request: SendBackRequest,
	work: SessionWork,
): Promise<Refusal | Round> {
	const elsewhere = await continuedElsewhere(db, session.id, work.pin);
	if (elsewhere !== undefined) return elsewhere;
	const heldRun = work.pin.runId;
	const asked = await sessionQuestion(db, session);
	const title = (await heldTask(session.projectPath, work.pin)).title ?? undefined;
	if (asked === null) return { answers: false, heldRun, points: numbered(request.points), title };
	const answer = request.points.filter(({ point }) => point === QUESTION_POINT);
	if (answer.length === 0) return { detail: asked.question, refusal: 'question' };
	const before = await unfinishedPoints(session, work, asked.question);
	const points = numbered([...answer, ...before]);
	return { answers: true, heldRun, points, title };
}

async function roundOf(
	db: WebDatabase,
	session: PipelineSessionRow,
	request: SendBackRequest,
): Promise<Refusal | Round> {
	if (isActiveSessionStatus(session.status))
		return { detail: 'the session is still going', refusal: 'session-open' };
	const work = await sessionWork(db, session);
	if (work === undefined) return answerRound(db, session, request);
	if (work.landedAt !== null) return { detail: 'the work has already landed', refusal: 'landed' };
	return heldRound(db, session, request, work);
}

interface SendInput {
	db: WebDatabase;
	launch: Pick<LaunchService, 'launchRecipe'>;
	launcher: RunLauncher;
	request: SendBackRequest;
	session: PipelineSessionRow;
}

async function startRound(input: SendInput, round: Round): Promise<SessionSending> {
	const { db, launch, launcher, session } = input;
	const { id } = await launch.launchRecipe({
		beforeStart: opener(input, round),
		hold: true,
		initiator: 'operator',
		launcher,
		launchTarget: resumedLaunch(session).launchTarget,
		parameters: { points: told(round) },
		projectDir: session.projectPath,
		recipeId: REWORK_RECIPE,
	});
	if (round.answers && round.tasks === undefined) await markAnswered(db, session, id);
	return { detail: '', refusal: null, sessionId: id };
}

// Without a hold, nothing but this tells two answers sent at the same moment apart.
const sendingNow = new Set<string>();

/**
 * Send points back on the version of a session's work that the page showed, or answer what its run
 * asked.
 * @param input The session, what the person wrote, and who sends it.
 * @param input.db The database.
 * @param input.launch What starts the new session.
 * @param input.launcher Who pressed it.
 * @param input.request The version the page showed, and the points.
 * @param input.session The session's row.
 * @returns The session that works on the points, or why none started.
 */
export async function sendSessionBack(input: SendInput): Promise<SessionSending> {
	const { db, request, session } = input;
	if (sendingNow.has(session.id))
		return refused({ detail: 'this is being sent already', refusal: 'session-open' });
	sendingNow.add(session.id);
	try {
		const round = await roundOf(db, session, request);
		return 'refusal' in round ? refused(round) : await startRound(input, round);
	} catch (err) {
		return refusalOf(err);
	} finally {
		sendingNow.delete(session.id);
	}
}
