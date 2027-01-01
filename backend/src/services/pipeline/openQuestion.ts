// A question asked before anything was built: no hold belongs to it, so there is no held work to look
// at, but somebody still has to answer. The run that asked is what keeps the sessions together.

import type { SentRound } from 'aidd-shared/runs/sent-points';

import { FileAiddStore } from 'aidd-shared/metadata/store';
import { parkedRecords } from 'aidd-shared/runs/parked-work';
import { readRunQuestion, type RunQuestion } from 'aidd-shared/runs/run-question';
import { readAnswerRound } from 'aidd-shared/runs/sent-points-file';
import { QUESTION_POINT } from 'aidd-shared/runs/sent-rules';
import { eq } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { SessionAsked } from '../../types.ts';
import type { PipelineSessionRow } from './types.ts';

import { runs } from '../../db/schema.ts';
import { scrubSecrets } from '../secretScrubber.ts';
import { answeredBy } from './answeredBy.ts';
import { isActiveSessionStatus } from './helpers.ts';
import { loadSessionOutcomes } from './sessionOutcomes.ts';
import { sessionQuestion, stoppedRuns } from './sessionQuestion.ts';
import { REWORK_RECIPE, sessionWork } from './sessionWork.ts';

export interface OpenQuestion extends SessionAsked {
	/** The tasks that wait for the answer. */
	records: string[];
	/** The answer this session itself was started with. */
	round: SentRound | undefined;
	/** The run that asked. */
	run: string;
}

// The session got an answer and ended without any work to look at: it asks the same again. A run that
// stopped without words of its own left only the title of the answer.
async function askedAgain(
	projectPath: string,
	{ heldRun, points }: SentRound,
): Promise<RunQuestion> {
	const title = points.find(({ point }) => point === QUESTION_POINT)?.title ?? '';
	const asked = await readRunQuestion(projectPath, heldRun);
	const choices = asked?.choices ?? [];
	return { choices: choices.map((choice) => scrubSecrets(choice)), question: title };
}

async function titles(projectPath: string, records: readonly string[]): Promise<string[]> {
	const store = new FileAiddStore(projectPath);
	return Promise.all(
		records.map(async (id) =>
			store.readFeature(id).then(
				({ title = id }) => title,
				() => id,
			),
		),
	);
}

interface AskingRun {
	id: string;
	summary: null | string;
}

// The run that asked and what belongs to it: the session's own last one, or for a session that only
// got the answer the one the answer belongs to.
async function asking(
	db: WebDatabase,
	{ id, projectPath, recipeId }: PipelineSessionRow,
): Promise<Pick<OpenQuestion, 'records' | 'round' | 'run'> | undefined> {
	const round = recipeId === REWORK_RECIPE ? await readAnswerRound(projectPath, id) : undefined;
	const [own] = await stoppedRuns(db, id);
	const run = own ?? (round && (await runRow(db, round.heldRun)));
	const records = parkedRecords(run?.summary).map((record) => record.id);
	return run === undefined || records.length === 0 ? undefined : { records, round, run: run.id };
}

async function runRow(db: WebDatabase, id: string): Promise<AskingRun | undefined> {
	const columns = { id: runs.id, summary: runs.summary };
	const [row] = await db.select(columns).from(runs).where(eq(runs.id, id));
	return row;
}

async function standingQuestion(
	db: WebDatabase,
	session: PipelineSessionRow,
	round: SentRound | undefined,
): Promise<null | RunQuestion> {
	const waits = await sessionQuestion(db, session);
	if (waits !== null || round === undefined) return waits;
	const outcome = (await loadSessionOutcomes(db, [session])).get(session.id);
	return outcome?.kind === 'done' ? null : askedAgain(session.projectPath, round);
}

/**
 * The question of an ended session that holds no work, as it stands now.
 * @param db The database.
 * @param session The session's row.
 * @returns Undefined when its run asked about no task, or when the task was decided another way.
 */
export async function openQuestion(
	db: WebDatabase,
	session: PipelineSessionRow,
): Promise<OpenQuestion | undefined> {
	const { id, projectPath, status } = session;
	if (isActiveSessionStatus(status) || (await sessionWork(db, session)) !== undefined)
		return undefined;
	const asked = await asking(db, session);
	if (asked === undefined) return undefined;
	const known = { ...asked, tasks: await titles(projectPath, asked.records) };
	const next = await answeredBy(db, projectPath, asked.run);
	if (next !== undefined && next !== id) return { ...known, answeredBy: next, question: null };
	const question = await standingQuestion(db, session, asked.round);
	return question === null ? undefined : { ...known, answeredBy: null, question };
}

/**
 * What the page of such a session shows.
 * @param db The database.
 * @param session The session's row.
 * @returns `asked`, or nothing to add to the report.
 */
export async function sessionAsked(
	db: WebDatabase,
	session: PipelineSessionRow,
): Promise<{ asked?: SessionAsked }> {
	const open = await openQuestion(db, session);
	if (open === undefined) return {};
	const { answeredBy, question, tasks } = open;
	return { asked: { answeredBy, question, tasks } };
}
