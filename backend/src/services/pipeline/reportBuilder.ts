import type { SessionOutcome } from 'aidd-shared/pipeline/sessionOutcomeLabels';

import { and, asc, count, desc, eq, inArray, isNull, lt, or } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type {
	LandSessionRequest,
	PipelineSessionLook,
	PipelineSessionRecord,
	PipelineSessionReport,
	SendBackRequest,
	SessionEvidence,
	SessionLanding,
	SessionSending,
} from '../../types.ts';
import type { RecipeService } from '../recipeService.ts';
import type { PipelineSessionRow } from './types.ts';

import { pipelineSessions, pipelineStepResults, runs } from '../../db/schema.ts';
import { clampLimit, type CursorPage, decodeCursor, encodeCursor } from '../pagination.ts';
import { loadHeldTasks } from './heldTasks.ts';
import { sessionHeldWork } from './heldWork.ts';
import { activeSessionStatuses } from './helpers.ts';
import { sessionAsked } from './openQuestion.ts';
import { loadOwnStepFailures } from './ownStepFailures.ts';
import { indexParkedWorkRuns } from './parkedWork.ts';
import { sessionCounts, toSessionRecord, toStepResultRecord } from './recordMappers.ts';
import {
	indexExecutionIdentities,
	indexTopLevelStepProgress,
	type PipelineIdentityIndexes,
	type PipelineProgressIndexes,
} from './sessionIndexes.ts';
import { landSessionWork } from './sessionLanding.ts';
import { sessionEvidence, sessionLook } from './sessionLook.ts';
import { loadSessionOutcomes } from './sessionOutcomes.ts';
import { sessionRound } from './sessionRound.ts';
import { sendSessionBack } from './sessionSendBack.ts';
import { loadWaitingSessions } from './waitingSessions.ts';

export class ReportBuilder {
	private readonly db: WebDatabase;
	private readonly recipeService: RecipeService | undefined;

	constructor(db: WebDatabase, recipeService?: RecipeService) {
		this.db = db;
		this.recipeService = recipeService;
	}

	async countActiveSessions(): Promise<number> {
		const rows = await this.db
			.select({ count: count() })
			.from(pipelineSessions)
			.where(inArray(pipelineSessions.status, [...activeSessionStatuses]));
		return rows[0]?.count ?? 0;
	}

	async getSession(id: string): Promise<PipelineSessionRecord | undefined> {
		const row = await this.findSessionRow(id);
		return row ? (await this.toRecords([row])).records[0] : undefined;
	}

	/**
	 * What a session comes to if it ends this way, for the metrics file written just before its row
	 * says so.
	 * @param id The session.
	 * @param ending The status and error it is about to end with.
	 * @param ending.errorMessage Its error, if it has one.
	 * @param ending.status Its terminal status.
	 * @returns The outcome, or undefined for a session that isn't there.
	 */
	async outcomeOnEnding(
		id: string,
		ending: { errorMessage: null | string; status: string },
	): Promise<SessionOutcome | undefined> {
		const row = await this.findSessionRow(id);
		if (!row) return undefined;
		return (await loadSessionOutcomes(this.db, [{ ...row, ...ending }])).get(id);
	}

	async listSessions(
		options: {
			cursor?: string;
			limit?: number;
		} = {},
	): Promise<CursorPage<PipelineSessionRecord>> {
		const limit = clampLimit(options.limit);
		const decoded = decodeCursor(options.cursor);
		const where = decoded
			? or(
					lt(pipelineSessions.startedAt, decoded.startedAt),
					and(
						eq(pipelineSessions.startedAt, decoded.startedAt),
						lt(pipelineSessions.id, decoded.id),
					),
				)
			: undefined;
		const rows = await this.db
			.select()
			.from(pipelineSessions)
			.where(where)
			.orderBy(desc(pipelineSessions.startedAt), desc(pipelineSessions.id))
			.limit(limit + 1);
		const hasNext = rows.length > limit;
		const page = rows.slice(0, limit);
		const last = page[page.length - 1];
		return {
			items: (await this.toRecords(page)).records,
			nextCursor:
				hasNext && last ? encodeCursor({ id: last.id, startedAt: last.startedAt }) : null,
		};
	}

	async listWaitingSessions(): Promise<PipelineSessionRecord[]> {
		return (await this.toRecords(await loadWaitingSessions(this.db, Date.now()))).records;
	}

	/**
	 * Land a session's held work as its page showed it, and close its task.
	 * @param id The session.
	 * @param request The version and the destination the page showed.
	 * @param rootDir aidd's own checkout.
	 * @returns What became of it, or undefined for a session that isn't there.
	 */
	async landWork(
		id: string,
		request: LandSessionRequest,
		rootDir: string,
	): Promise<SessionLanding | undefined> {
		const session = await this.findSessionRow(id);
		if (session === undefined) return undefined;
		const outcome = (await loadSessionOutcomes(this.db, [session])).get(id) ?? null;
		return landSessionWork({ db: this.db, outcome, request, rootDir, session });
	}

	/**
	 * Send points back on a session's held work.
	 * @param id The session.
	 * @param request The version the page showed, and the points.
	 * @param by What starts the new session, and who asked.
	 * @returns What became of it, or undefined for a session that isn't there.
	 */
	async sendBack(
		id: string,
		request: SendBackRequest,
		by: Pick<Parameters<typeof sendSessionBack>[0], 'launch' | 'launcher'>,
	): Promise<SessionSending | undefined> {
		const session = await this.findSessionRow(id);
		return session && sendSessionBack({ ...by, db: this.db, request, session });
	}

	/**
	 * What there is to look at in a session's held or landed work.
	 * @param id The session.
	 * @returns Undefined for a session that isn't there, null for one with nothing to look at.
	 */
	async getLook(id: string): Promise<null | PipelineSessionLook | undefined> {
		const row = await this.findSessionRow(id);
		return row && sessionLook(this.db, row);
	}

	async getEvidence(id: string, path: string): Promise<SessionEvidence | undefined> {
		const row = await this.findSessionRow(id);
		return row && sessionEvidence(this.db, row, path);
	}

	async getReport(id: string): Promise<PipelineSessionReport | undefined> {
		const row = await this.findSessionRow(id);
		if (!row) return undefined;
		const [stepRows, recipeSteps] = await Promise.all([
			this.db
				.select()
				.from(pipelineStepResults)
				.where(eq(pipelineStepResults.sessionId, id))
				.orderBy(pipelineStepResults.displayOrder),
			this.readRecipeSteps(row.recipeId),
		]);
		// The progress comes from the rows the report shows, so the two can't disagree.
		const progress = indexTopLevelStepProgress(stepRows);
		const { identities, records } = await this.toRecords([row], progress);
		const session = records[0];
		if (session === undefined) return undefined;
		return {
			...(await sessionHeldWork(this.db, row)),
			...(await sessionRound(row)),
			...(await sessionAsked(this.db, row)),
			recipeSteps,
			session,
			stepResults: stepRows.map((step) =>
				toStepResultRecord(
					step,
					step.runId === null ? null : (identities.byRunId.get(step.runId) ?? null),
				),
			),
		};
	}

	private async toRecords(
		rows: PipelineSessionRow[],
		known?: PipelineProgressIndexes,
	): Promise<{ identities: PipelineIdentityIndexes; records: PipelineSessionRecord[] }> {
		const ids = rows.map((row) => row.id);
		const [identities, progress, ownFailures, outcomes, heldTasks] = await Promise.all([
			this.loadIdentityIndexes(ids),
			known ?? this.loadTopLevelStepProgress(ids),
			loadOwnStepFailures(this.db, rows),
			loadSessionOutcomes(this.db, rows),
			loadHeldTasks(this.db, rows),
		]);
		const records = rows.map((row) =>
			toSessionRecord(row, sessionCounts(progress, ownFailures, row.id), {
				activeTopLevelStep: progress.activeBySessionId.get(row.id) ?? null,
				executionIdentities: identities.bySessionId.get(row.id) ?? [],
				heldTask: heldTasks.get(row.id) ?? null,
				outcome: outcomes.get(row.id) ?? null,
				parkedWorkRuns: identities.parkedWorkBySessionId.get(row.id) ?? 0,
			}),
		);
		return { identities, records };
	}

	private async findSessionRow(id: string): Promise<PipelineSessionRow | undefined> {
		return (
			await this.db
				.select()
				.from(pipelineSessions)
				.where(eq(pipelineSessions.id, id))
				.limit(1)
		)[0];
	}

	private async loadIdentityIndexes(sessionIds: string[]): Promise<PipelineIdentityIndexes> {
		if (sessionIds.length === 0)
			return { ...indexExecutionIdentities([]), parkedWorkBySessionId: new Map() };
		const rows = await this.db
			.select({
				backend: runs.backend,
				id: runs.id,
				model: runs.model,
				pipelineSessionId: runs.pipelineSessionId,
				provider: runs.provider,
				reasoningEffort: runs.reasoningEffort,
				summary: runs.summary,
			})
			.from(runs)
			.where(inArray(runs.pipelineSessionId, sessionIds))
			.orderBy(asc(runs.startedAt), asc(runs.id));
		return {
			...indexExecutionIdentities(rows),
			parkedWorkBySessionId: indexParkedWorkRuns(rows),
		};
	}

	private async loadTopLevelStepProgress(sessionIds: string[]): Promise<PipelineProgressIndexes> {
		if (sessionIds.length === 0) return indexTopLevelStepProgress([]);
		const rows = await this.db
			.select()
			.from(pipelineStepResults)
			.where(
				and(
					inArray(pipelineStepResults.sessionId, sessionIds),
					eq(pipelineStepResults.depth, 0),
					isNull(pipelineStepResults.parentStepResultId),
					eq(pipelineStepResults.phase, 'step'),
					inArray(pipelineStepResults.status, [
						'completed',
						'queued',
						'running',
						'skipped',
					]),
				),
			)
			.orderBy(desc(pipelineStepResults.displayOrder));
		return indexTopLevelStepProgress(rows);
	}

	private async readRecipeSteps(recipeId: string): Promise<PipelineSessionReport['recipeSteps']> {
		if (!this.recipeService) return [];
		try {
			const recipe = await this.recipeService.readRecipe(recipeId);
			return recipe.steps;
		} catch {
			// A deleted recipe must not make a persisted session report unreadable.
			return [];
		}
	}
}
