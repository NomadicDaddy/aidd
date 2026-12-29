// The real step loop, lifecycle, report and reconciler over a migrated in-memory database, with a
// run service that only records what it was asked to launch.

import { Database } from 'bun:sqlite';
import { eq } from 'drizzle-orm';

import type { WebDatabase } from '../../../backend/src/db/client.ts';
import type { ExecutionContext } from '../../../backend/src/services/pipeline/types.ts';
import type { RecipeService } from '../../../backend/src/services/recipeService.ts';
import type { RunService } from '../../../backend/src/services/runService.ts';
import type { SkillService } from '../../../backend/src/services/skillService.ts';
import type { TelemetryService } from '../../../backend/src/services/telemetryService.ts';
import type { RecipeDefinition } from '../../../backend/src/types.ts';
import type { WebSocketHub } from '../../../backend/src/webSocketHub.ts';

import { wrapWebDatabase } from '../../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../../backend/src/db/migrate.ts';
import { pipelineSessions, pipelineStepResults, runs } from '../../../backend/src/db/schema.ts';
import { BroadcastService } from '../../../backend/src/services/pipeline/broadcastService.ts';
import { ReportBuilder } from '../../../backend/src/services/pipeline/reportBuilder.ts';
import { SessionLifecycle } from '../../../backend/src/services/pipeline/sessionLifecycle.ts';
import { StepExecutor } from '../../../backend/src/services/pipeline/stepExecutor.ts';
import { TEST_LAUNCHER } from './launcher.ts';

export const SESSION_ID = 'pipe_no_work_resume';

export const RECIPE = {
	steps: [
		{
			configJson: { skipRemainingOnNoWork: true },
			id: 's1',
			name: 'Run coding',
			stepType: 'aidd-cli',
		},
		{ configJson: { prompt: 'Review.' }, id: 's2', name: 'Review', stepType: 'aidd-cli' },
		{ configJson: { prompt: 'Fix.' }, id: 's3', name: 'Remediate', stepType: 'aidd-cli' },
		{ configJson: { prompt: 'Record.' }, id: 's4', name: 'Document', stepType: 'aidd-cli' },
	],
} as unknown as RecipeDefinition;

export type NoWorkPipeline = ReturnType<typeof noWorkPipeline>;

/** What a coding run left on its row. */
export type RunEnding = Partial<typeof runs.$inferInsert>;

/** The harness. Its coding runs end as `coding` says; every other run records real work. */
export function noWorkPipeline(projectPath: string, coding: RunEnding) {
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	const { db } = wrapWebDatabase(sqlite);
	const launched: string[] = [];
	const runService = {
		getRun: async (id: string) =>
			(await db.select().from(runs).where(eq(runs.id, id)).limit(1))[0],
		launchRun: async (request: { mode?: string }) => {
			const mode = request.mode ?? 'coding';
			launched.push(mode);
			const ending = mode === 'coding' ? coding : {};
			return insertRun(db, projectPath, `run_launched_${launched.length}`, ending);
		},
		readOutput: async () => ({ output: '[aidd] claude-code run started' }),
		requestRetentionSweep: () => {},
	} as unknown as RunService;
	const report = new ReportBuilder(db);
	const telemetryService = {
		recordCompletionBySessionId: async () => {},
	} as unknown as TelemetryService;
	const lifecycle = new SessionLifecycle({
		activeExecutions: new Map(),
		activeShellProcesses: new Map(),
		broadcast: new BroadcastService({ broadcast: () => {} } as unknown as WebSocketHub),
		db,
		forceStopFlags: new Set(),
		report,
		runService,
		stopFlags: new Set(),
		telemetryService,
	});
	const executor = new StepExecutor({
		activeShellProcesses: new Map(),
		db,
		forceStopFlags: new Set(),
		getAllowedRoots: () => [],
		lifecycle,
		recipeService: {} as RecipeService,
		runService,
		skillService: {} as SkillService,
		stopFlags: new Set(),
		telemetryService,
	});
	return { db, executor, launched, lifecycle, projectPath, report, sqlite };
}

export async function insertRun(
	db: WebDatabase,
	projectPath: string,
	id: string,
	ending: RunEnding,
) {
	const row = {
		backend: 'claude-code',
		completedAt: 2,
		exitCode: 0,
		id,
		mode: 'coding',
		pipelineSessionId: SESSION_ID,
		projectName: 'example',
		projectPath,
		source: 'web',
		startedAt: 1,
		status: 'completed',
		stopReason: 'completed',
		summary: 'Done.',
		...ending,
	};
	await db.insert(runs).values(row);
	return { ...row, model: null };
}

export async function seedSession(
	h: NoWorkPipeline,
	ending: Partial<typeof pipelineSessions.$inferInsert> = {},
): Promise<void> {
	await h.db.insert(pipelineSessions).values({
		currentStepIndex: 0,
		id: SESSION_ID,
		parametersJson: '{}',
		projectName: 'example',
		projectPath: h.projectPath,
		recipeId: 'coding',
		recipeName: 'coding',
		startedAt: 1,
		status: 'running',
		totalSteps: RECIPE.steps.length,
		...ending,
	});
}

/** A step row as a run that finished before the restart left it. */
export async function seedStepRow(
	db: WebDatabase,
	sequenceNumber: number,
	status: 'completed' | 'failed' | 'skipped',
	runId: null | string,
): Promise<void> {
	const step = RECIPE.steps[sequenceNumber - 1];
	if (!step) throw new Error(`no step ${sequenceNumber}`);
	await db.insert(pipelineStepResults).values({
		completedAt: 2,
		depth: 0,
		displayOrder: sequenceNumber,
		id: `row_seed_${sequenceNumber}`,
		phase: 'step',
		runId,
		sequenceNumber,
		sessionId: SESSION_ID,
		startedAt: 1,
		status,
		stepDefinitionId: step.id,
		stepName: step.name,
		stepType: step.stepType,
	});
}

export function context(h: NoWorkPipeline, displayOrder = 0): ExecutionContext {
	return {
		depth: 0,
		displayOrder,
		initiator: 'operator',
		launcher: TEST_LAUNCHER,
		lineage: [],
		parameters: {},
		projectDir: h.projectPath,
		sessionId: SESSION_ID,
	};
}

/** Where a restarted panel's reconciler says to carry on from. */
export async function resolution(h: NoWorkPipeline) {
	const session = (
		await h.db.select().from(pipelineSessions).where(eq(pipelineSessions.id, SESSION_ID))
	)[0];
	if (!session) throw new Error('session missing');
	return await h.lifecycle.deriveResumeResolution(session);
}

/** Restart the session between two steps: the reconciler says where, the executor carries on. */
export async function resume(h: NoWorkPipeline, recipe: RecipeDefinition = RECIPE) {
	const { displayOrder, inFlightStep, startSequenceNumber } = await resolution(h);
	if (inFlightStep !== undefined) throw new Error('a step was still in flight');
	return await h.executor.executeRecipeSteps(
		recipe,
		context(h, displayOrder),
		undefined,
		startSequenceNumber,
	);
}

export async function stepRows(db: WebDatabase) {
	return (
		await db
			.select()
			.from(pipelineStepResults)
			.where(eq(pipelineStepResults.sessionId, SESSION_ID))
	).sort((a, b) => a.sequenceNumber - b.sequenceNumber);
}
