import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import {
	deriveSessionOutcome,
	type SessionOutcomeInput,
} from 'aidd-shared/pipeline/sessionOutcome';
import { type SessionOutcome } from 'aidd-shared/pipeline/sessionOutcomeLabels';
import { heldWorktrees } from 'aidd-shared/runs/held-session';
import { parkedRecords } from 'aidd-shared/runs/parked-work';
import { asc, inArray } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { PipelineSessionRow } from './types.ts';

import { pipelineStepResults, runs } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import { isActiveSessionStatus } from './helpers.ts';
import { settledRecordLookup } from './settledRecords.ts';

type EndedSession = Pick<PipelineSessionRow, 'errorMessage' | 'id' | 'projectPath' | 'status'>;

/** The project's held branches, or undefined when they could not be read. */
type HeldPins = Promise<HeldRunPin[] | undefined>;

interface SessionRun {
	branch: null | string;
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
			branch: runs.worktreeBranch,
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

// The branch the session's work still waits on. The pin goes when the work lands, and this with it.
// With no pins to read, the runs' own rows still say where the work was put, though not its head.
async function heldBranch(
	own: SessionRun[],
	pins: () => HeldPins,
): Promise<SessionOutcomeInput['held']> {
	const held = own.filter((run) => run.mergeStatus === 'held');
	if (held.length === 0) return undefined;
	const read = await pins();
	if (read !== undefined) return read.find(({ runId }) => own.some((run) => run.id === runId));
	const branch = held.at(-1)?.branch;
	return branch ? { branch } : undefined;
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
		const named = own.flatMap((run) => parkedRecords(run.summary)).map(({ id }) => id);
		const outcome = deriveSessionOutcome({
			errorMessage: session.errorMessage,
			held: await heldBranch(own, () => pinsOf(session.projectPath)),
			runs: own.map((run) => ({ ...run, lapsed: run.startedAt < askedSince })),
			settled: await settledOf(session.projectPath, named),
			status: session.status,
			steps: steps.filter((step) => step.sessionId === session.id),
		});
		if (outcome !== undefined) outcomes.set(session.id, outcome);
	}
	return outcomes;
}
