import { Database } from 'bun:sqlite';
import { mkdir, readFile, utimes } from 'node:fs/promises';
import { join } from 'node:path';

import type { ResolvedConfig, ResolvedWebConfig } from 'aidd-shared/config';

import { type WebDatabase, wrapWebDatabase } from '../../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../../backend/src/db/migrate.ts';
import { directorCycles, pipelineSessions, suggestions } from '../../../backend/src/db/schema.ts';
import type { ChatAgentToolContext } from '../../../backend/src/services/director/chatAgentTools/types.ts';
import type { DirectorChatService } from '../../../backend/src/services/director/chatService.ts';
import { normalizeRecipe } from '../../../backend/src/services/recipeNormalize.ts';
import { DirectorService } from '../../../backend/src/services/directorService.ts';
import { ProjectService } from '../../../backend/src/services/projectService.ts';
import { RunService } from '../../../backend/src/services/runService.ts';
import { TelemetryService } from '../../../backend/src/services/telemetryService.ts';
import { WebSocketHub } from '../../../backend/src/webSocketHub.ts';
import { testTempDir } from '../../_helpers/temp.ts';
import { removeTempTree } from './remove-temp-tree.ts';
import { unusedJournalPath } from './telemetry-journal.ts';

// A real database, project registry and DirectorService for feature-coverage-cadence.test.ts. Recipes
// come from the repository's own recipes/ folder; launching one records the launch and inserts the
// pipeline session row a real launch would, so nothing runs.

const DAY_MS = 86_400_000;
const recipesDir = join(import.meta.dir, '..', '..', '..', 'recipes');

type RecipeServices = ConstructorParameters<typeof DirectorService>[8];

export interface RecipeLaunch {
	parameters: Record<string, string> | undefined;
	projectDir: string;
	recipeId: string;
}

export async function loadRecipe(name: string) {
	const raw = await readFile(join(recipesDir, `${name}.json`), 'utf8');
	return normalizeRecipe(JSON.parse(raw), name);
}

/** Writes a coverage report whose mtime is `ageDays` before `now`. */
export async function writeCoverageReport(
	projectDir: string,
	name: string,
	ageDays: number,
	now: number,
): Promise<void> {
	const path = join(projectDir, '.aidd', 'reports', name);
	await mkdir(join(projectDir, '.aidd', 'reports'), { recursive: true });
	await Bun.write(path, '# Feature coverage audit\n');
	const when = new Date(now - ageDays * DAY_MS);
	await utimes(path, when, when);
}

function recipeServices(db: WebDatabase, launches: RecipeLaunch[]): RecipeServices {
	const fake = {
		pipelineService: {
			launchRecipe: async (input: RecipeLaunch) => {
				launches.push(input);
				const id = `pipe_${launches.length}`;
				await db.insert(pipelineSessions).values({
					currentStepIndex: 0,
					id,
					parametersJson: JSON.stringify(input.parameters ?? {}),
					projectName: 'sample-project',
					projectPath: input.projectDir,
					recipeId: input.recipeId,
					recipeName: input.recipeId,
					recipeSha256: null,
					startedAt: Date.now(),
					status: 'queued',
					totalSteps: 1,
				});
				return { id };
			},
		},
		recipeService: { findRecipeByName: loadRecipe },
	};
	return fake as unknown as RecipeServices;
}

function webConfig(workspace: string): ResolvedWebConfig {
	return {
		allowRemote: false,
		allowedOrigins: [],
		allowedRoots: [workspace],
		autoChainLimit: 3,
		autoChainRuns: false,
		dataDir: join(workspace, 'data'),
		hostname: '127.0.0.1',
		ignoredFolders: ['.git', 'node_modules'],
		maxConcurrentRuns: 2,
		maxConcurrentRunsPerProject: 2,
		port: 3212,
		showSpernakitProject: false,
		spernakitFleetManifest: null,
		spernakitInitScript: null,
		spernakitTemplateRef: null,
		spernakitTemplateRepo: 'NomadicDaddy/spernakit',
		templates: [],
		traceDataMovement: true,
		useWorktrees: false,
	} as ResolvedWebConfig;
}

export async function cadenceHarness() {
	const workspace = await testTempDir('aidd-cadence-');
	const rootDir = await testTempDir('aidd-cadence-root-');
	const projectDir = join(workspace, 'sample-project');
	await mkdir(join(projectDir, '.aidd'), { recursive: true });
	await Bun.write(join(projectDir, '.aidd', 'spec.md'), '# Sample\n');
	const web = webConfig(workspace);
	const config = { cli: 'native', web } as unknown as { web: ResolvedWebConfig } & ResolvedConfig;
	const sqlite = new Database(':memory:');
	sqlite.exec('PRAGMA foreign_keys = ON;');
	migrateWebDatabase(sqlite);
	const { commands, db } = wrapWebDatabase(sqlite);
	const hub = new WebSocketHub();
	const projectService = new ProjectService(web);
	const telemetry = new TelemetryService({ commands, db, journalPath: unusedJournalPath() });
	const runService = new RunService(
		config,
		db,
		commands,
		hub,
		projectService,
		rootDir,
		telemetry,
	);
	const launches: RecipeLaunch[] = [];
	const service = new DirectorService(
		config,
		db,
		commands,
		hub,
		projectService,
		runService,
		undefined,
		undefined,
		recipeServices(db, launches),
	);
	const cleanup = async (): Promise<void> => {
		runService.markDisposed();
		sqlite.close();
		await removeTempTree(workspace);
		await removeTempTree(rootDir);
	};
	// The chat tool context and chat service are private; the chat agent calls the same object.
	const { chatService } = service as unknown as { chatService: DirectorChatService };
	const { chatAgent } = chatService as unknown as {
		chatAgent: { toolContext: ChatAgentToolContext };
	};
	const chatTools = chatAgent.toolContext;
	return {
		chatService,
		chatTools,
		cleanup,
		commands,
		config,
		db,
		hub,
		launches,
		projectDir,
		service,
	};
}

/** Seeds one pending suggestion for sample-project with the given recipe. */
export async function seedSuggestion(db: WebDatabase, id: string, recipe: string): Promise<void> {
	const now = Date.now();
	await db
		.insert(directorCycles)
		.values({ id: `cycle_${id}`, startedAt: now, status: 'completed' });
	await db.insert(suggestions).values({
		createdAt: now,
		cycleId: `cycle_${id}`,
		description: 'desc',
		id,
		projectId: 'sample-project',
		reasoning: 'because',
		riskLevel: 'LOW',
		status: 'pending',
		suggestedRecipe: recipe,
		taskType: 'artifact_maintenance',
		title: `Run ${recipe}`,
	});
}
