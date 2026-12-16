import { Database } from 'bun:sqlite';
import { eq } from 'drizzle-orm';
import { join } from 'node:path';

import type { WebDatabase } from '../../../backend/src/db/client.ts';
import type { RecipeService } from '../../../backend/src/services/recipeService.ts';
import type { RunService } from '../../../backend/src/services/runService.ts';
import type { SkillService } from '../../../backend/src/services/skillService.ts';
import type { TelemetryService } from '../../../backend/src/services/telemetryService.ts';
import type { ExecutionContext } from '../../../backend/src/services/pipeline/types.ts';
import type { RecipeDefinition, RecipeStepDefinition } from '../../../backend/src/types.ts';
import type { WebSocketHub } from '../../../backend/src/webSocketHub.ts';

import { wrapWebDatabase } from '../../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../../backend/src/db/migrate.ts';
import { pipelineSessions, pipelineStepResults, runs } from '../../../backend/src/db/schema.ts';
import { BroadcastService } from '../../../backend/src/services/pipeline/broadcastService.ts';
import { ReportBuilder } from '../../../backend/src/services/pipeline/reportBuilder.ts';
import { SessionLifecycle } from '../../../backend/src/services/pipeline/sessionLifecycle.ts';
import { StepExecutor } from '../../../backend/src/services/pipeline/stepExecutor.ts';
import { testTempDir } from '../../_helpers/temp.ts';

export const SESSION_ID = 'pipe_boundary';

/** A hook that writes outside .aidd/, from the project root. */
export const WRITES_OUTSIDE = { command: 'printf leaked > outside.txt' };
/** A hook that writes only under .aidd/. */
export const WRITES_INSIDE = { command: 'mkdir -p .aidd && printf ok > .aidd/hook.txt' };

export async function git(cwd: string, ...args: string[]): Promise<void> {
	const proc = Bun.spawn(['git', ...args], {
		cwd,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if ((await proc.exited) !== 0) {
		throw new Error(`git ${args.join(' ')} failed: ${await new Response(proc.stderr).text()}`);
	}
}

/**
 * A committed git project, so the write guard has a baseline to measure against.
 * @returns The project directory.
 */
export async function gitProject(): Promise<string> {
	const projectDir = await testTempDir('aidd-hook-boundary-');
	await git(projectDir, 'init');
	await git(projectDir, 'config', 'user.email', 'test@example.com');
	await git(projectDir, 'config', 'user.name', 'Test');
	await Bun.write(join(projectDir, 'README.md'), 'base\n');
	await git(projectDir, 'add', '.');
	await git(projectDir, 'commit', '-m', 'base');
	return projectDir;
}

/**
 * A managed step whose run's prompt names it in the launched list.
 * @param id - The step id, which is also its prompt.
 * @param extra - Hooks, onFailure or retries.
 * @returns The step definition.
 */
export function managed(
	id: string,
	extra: Partial<RecipeStepDefinition> = {},
): RecipeStepDefinition {
	return { configJson: { prompt: id }, id, name: id, stepType: 'aidd-cli', ...extra };
}

/**
 * A migrated database, the real lifecycle and executor over it, real shell hooks in the project,
 * and a run service that records each launched prompt. A prompt listed in `exitCodes` ends failed
 * with that exit code; every other run completes.
 * @param projectDir - The project the session works in.
 * @param recipes - Recipes a recipe-ref step can name.
 * @param exitCodes - Prompt to failing exit code.
 * @returns The harness.
 */
export function boundaryHarness(
	projectDir: string,
	recipes: Record<string, RecipeDefinition> = {},
	exitCodes: Record<string, number> = {},
) {
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	const { db } = wrapWebDatabase(sqlite);
	const launched: string[] = [];
	const stopFlags = new Set<string>();
	const runService = {
		getRun: async (id: string) =>
			(await db.select().from(runs).where(eq(runs.id, id)).limit(1))[0],
		launchRun: async (request: { prompt?: string }) => {
			const prompt = request.prompt ?? '';
			launched.push(prompt);
			return insertRun(db, `run_${launched.length}`, exitCodes[prompt], projectDir);
		},
		readOutput: async () => ({ output: '' }),
	} as unknown as RunService;
	const lifecycle = new SessionLifecycle({
		activeExecutions: new Map(),
		activeShellProcesses: new Map(),
		broadcast: new BroadcastService({ broadcast: () => {} } as unknown as WebSocketHub),
		db,
		forceStopFlags: new Set(),
		report: new ReportBuilder(db),
		runService,
		stopFlags: new Set(),
		telemetryService: {} as TelemetryService,
	});
	const executor = new StepExecutor({
		activeShellProcesses: new Map(),
		db,
		forceStopFlags: new Set(),
		getAllowedRoots: () => [projectDir],
		lifecycle,
		recipeService: {
			findRecipeByName: async (name: string) => recipes[name],
		} as unknown as RecipeService,
		runService,
		skillService: {} as SkillService,
		stopFlags,
		telemetryService: { recordStart: async () => undefined } as unknown as TelemetryService,
	});
	return { db, executor, launched, lifecycle, sqlite, stopFlags };
}

/**
 * A run row as the managed CLI leaves it.
 * @param db - The web database.
 * @param id - The run id.
 * @param exitCode - The failing exit code, or undefined for a completed run.
 * @param projectPath - The project.
 * @returns The run, as launchRun returns it.
 */
export async function insertRun(
	db: WebDatabase,
	id: string,
	exitCode: number | undefined,
	projectPath: string,
) {
	const row = {
		backend: 'claude-code',
		completedAt: 2,
		exitCode: exitCode ?? 0,
		id,
		mode: 'coding',
		pipelineSessionId: SESSION_ID,
		projectName: 'example',
		projectPath,
		source: 'web',
		startedAt: 1,
		status: exitCode === undefined ? 'completed' : 'failed',
		summary: 'Done.',
	};
	await db.insert(runs).values(row);
	return { ...row, model: null };
}

export async function seedSession(
	db: WebDatabase,
	projectDir: string,
	steps: number,
): Promise<void> {
	await db.insert(pipelineSessions).values({
		currentStepIndex: 0,
		id: SESSION_ID,
		metadataOnly: 1,
		parametersJson: '{}',
		projectName: 'example',
		projectPath: projectDir,
		recipeId: 'recipe',
		recipeName: 'recipe',
		startedAt: 1,
		status: 'running',
		totalSteps: steps,
	});
}

export function metadataContext(projectDir: string, displayOrder = 0): ExecutionContext {
	return {
		depth: 0,
		displayOrder,
		initiator: 'operator',
		lineage: ['recipe'],
		metadataOnly: true,
		parameters: {},
		projectDir,
		sessionId: SESSION_ID,
	};
}

export async function sessionRows(db: WebDatabase) {
	return db
		.select()
		.from(pipelineStepResults)
		.where(eq(pipelineStepResults.sessionId, SESSION_ID));
}
