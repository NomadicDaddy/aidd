import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import { deriveSessionOutcome } from 'aidd-shared/pipeline/sessionOutcome';
import { type SessionOutcome } from 'aidd-shared/pipeline/sessionOutcomeLabels';
import { heldWorktrees } from 'aidd-shared/runs/held-session';
import { parkedRecords } from 'aidd-shared/runs/parked-work';
import { asc, inArray } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { PipelineSessionRow } from './types.ts';

import { pipelineStepResults, runs } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import { answeredBy } from './answeredBy.ts';
import { isActiveSessionStatus } from './helpers.ts';
import { speaksFor } from './sessionWork.ts';
import { settledRecordLookup } from './settledRecords.ts';

type EndedSession = Pick<PipelineSessionRow, 'errorMessage' | 'id' | 'projectPath' | 'status'>;

/** The project's held branches, or undefined when they could not be read. */
type HeldPins = Promise<HeldRunPin[] | undefined>;

interface SessionRun {
	id: string;
	mergeStatus: null | string;
	sessionId: null | string;
	startedAt: number;
	status: string;
	stopReason: null | string;
	summary: null | string;
}

function loadRuns(db: WebDatabase, ids: string[]): Promise<SessionRun[]> {
	return db
		.select({
			id: runs.id,
			mergeStatus: runs.worktreeMergeStatus,
			sessionId: runs.pipelineSessionId,
			startedAt: runs.startedAt,
			status: runs.status,
			stopReason: runs.stopReason,
			summary: runs.summary,
		})
		.from(runs)
		.where(inArray(runs.pipelineSessionId, ids))
		.orderBy(asc(runs.startedAt), asc(runs.id))
		.execute();
}

async function readPins(projectPath: string): HeldPins {
	try {
		return await heldWorktrees(projectPath);
	} catch (err) {
		webLogger.warn({ err, projectPath }, 'sessionOutcomes: held branches could not be read');
		return undefined;
	}
}

// Whether the session's work still waits on a branch. The pin goes when the work lands, and this with
// it. With no pins to read, the runs' own rows still say that the work was held.
async function stillHeld(
	session: string,
	own: SessionRun[],
	pins: () => HeldPins,
): Promise<boolean> {
	if (!own.some((run) => run.mergeStatus === 'held')) return false;
	const read = await pins();
	const runIds = new Set(own.map(({ id }) => id));
	return read === undefined || read.some((pin) => speaksFor(pin, session, runIds));
}

/**
 * Whether a run stopped for a person's decision.
 * @param run The run's row.
 * @param run.stopReason Why it stopped.
 * @param run.summary What it says itself, which names a record it parked.
 * @returns True for a run that waits, or waited, for an answer.
 */
export function stoppedForDecision({
	stopReason,
	summary,
}: Pick<SessionRun, 'stopReason' | 'summary'>): boolean {
	return stopReason === 'blocked_needs_user_input' || parkedRecords(summary).length > 0;
}

// A run whose question was answered waits for nobody, whatever its record still says.
async function asWaiting(
	db: WebDatabase,
	projectPath: string,
	run: SessionRun,
	askedSince: number,
): Promise<{ lapsed: boolean } & SessionRun> {
	if (stoppedForDecision(run) && (await answeredBy(db, projectPath, run.id)) !== undefined)
		return { ...run, lapsed: true, summary: null };
	return { ...run, lapsed: run.startedAt < askedSince };
}

/**
 * What each finished session came to, worked out from its steps, its runs, its hold and the records
 * its runs parked as they stand now, so a session whose branch has landed, or whose record was
 * decided since, reads as done.
 * @param db The web database.
 * @param sessions The sessions to answer for, with the status each ended with.
 * @param askedSince A question a run asked before this time is no reason to wait. By default every
 * question is one, since nothing shows whether it was answered.
 * @returns Outcomes by session id; a session that still runs is absent.
 */
export async function loadSessionOutcomes(
	db: WebDatabase,
	sessions: readonly EndedSession[],
	askedSince = 0,
): Promise<Map<string, SessionOutcome>> {
	const outcomes = new Map<string, SessionOutcome>();
	const ended = sessions.filter((session) => !isActiveSessionStatus(session.status));
	if (ended.length === 0) return outcomes;
	const ids = ended.map((session) => session.id);
	const [steps, sessionRuns] = await Promise.all([
		db.select().from(pipelineStepResults).where(inArray(pipelineStepResults.sessionId, ids)),
		loadRuns(db, ids),
	]);
	const settledOf = settledRecordLookup();
	const pinsByProject = new Map<string, HeldPins>();
	const pinsOf = (projectPath: string): HeldPins => {
		const pins = pinsByProject.get(projectPath) ?? readPins(projectPath);
		pinsByProject.set(projectPath, pins);
		return pins;
	};
	for (const session of ended) {
		const own = sessionRuns.filter((run) => run.sessionId === session.id);
		const standing = await Promise.all(
			own.map((run) => asWaiting(db, session.projectPath, run, askedSince)),
		);
		const named = standing.flatMap((run) => parkedRecords(run.summary)).map(({ id }) => id);
		const outcome = deriveSessionOutcome({
			errorMessage: session.errorMessage,
			held: await stillHeld(session.id, own, () => pinsOf(session.projectPath)),
			runs: standing,
			settled: await settledOf(session.projectPath, named),
			status: session.status,
			steps: steps.filter((step) => step.sessionId === session.id),
		});
		if (outcome !== undefined) outcomes.set(session.id, outcome);
	}
	return outcomes;
}
