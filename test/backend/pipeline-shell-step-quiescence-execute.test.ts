import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { AutoFixRunner } from '../../backend/src/services/pipeline/autoFixRunner.ts';
import type { HookRunner } from '../../backend/src/services/pipeline/hookRunner.ts';
import type { SessionLifecycle } from '../../backend/src/services/pipeline/sessionLifecycle.ts';
import type { StepContainment } from '../../backend/src/services/pipeline/shellQuiescence.ts';
import type { StepDispatcher } from '../../backend/src/services/pipeline/stepDispatcher.ts';
import type { RecipeConfigValue } from '../../backend/src/types.ts';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import { pipelineStepResults, type StepFailureKind } from '../../backend/src/db/schema.ts';
import { ShellCommandRunner } from '../../backend/src/services/pipeline/shellCommandRunner.ts';
import { ShellStepHandler } from '../../backend/src/services/pipeline/shellStepHandler.ts';
import {
	insertStepResult,
	markStepRowRunning,
	setStepRowFailureKind,
} from '../../backend/src/services/pipeline/stepRowWriter.ts';
import { executeStep } from '../../backend/src/services/pipeline/stepRunner.ts';
import { isProcessAlive } from '../../shared/src/lib/processTree.ts';
import { allowProcessStops, stopReported } from '../_helpers/process-stops.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// The metadata-only step's write-boundary diff ran as soon as the shell exited, so a detached
// child the step started wrote outside .aidd/ after the step had already completed
// (cli-write-allowlist-guard clause 9). These drive the real executeStep with the real shell
// handler and runner in a disposable repository, as the finding's spec asks (Roger, #45731).

const SESSION_ID = 'pipe_quiescence';
const bunPath = process.execPath.replaceAll('\\', '/');

async function git(cwd: string, ...args: string[]): Promise<void> {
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

function lifecycle(db: ReturnType<typeof wrapWebDatabase>['db']): SessionLifecycle {
	return {
		completeStep: async (input: {
			completedAt: number;
			errorMessage?: string | undefined;
			resultId: string;
			status: string;
		}) => {
			await db
				.update(pipelineStepResults)
				.set({
					completedAt: input.completedAt,
					errorMessage: input.errorMessage ?? null,
					status: input.status as 'completed',
				})
				.where(eq(pipelineStepResults.id, input.resultId));
		},
		createStepResult: async (input: Parameters<typeof insertStepResult>[1]) =>
			insertStepResult(db, input),
		markStepRunning: async (resultId: string, startedAt: number) =>
			markStepRowRunning(db, resultId, startedAt),
		progress: { publishActive: async () => {} },
		setStepFailureKind: async (
			resultId: string,
			failureKind: null | StepFailureKind,
			errorMessage?: string,
		) => setStepRowFailureKind(db, resultId, failureKind, errorMessage),
		setStepRunId: async () => {},
	} as unknown as SessionLifecycle;
}

/** A disposable repository, a pipeline database, and executeStep wired to the real shell path. */
async function withPipeline(
	run: (input: {
		db: ReturnType<typeof wrapWebDatabase>['db'];
		execute: (
			command: string,
			containment?: (required: boolean) => StepContainment,
		) => ReturnType<typeof executeStep>;
		projectDir: string;
	}) => Promise<void>,
): Promise<void> {
	const projectDir = await testTempDir('aidd-step-quiescence-');
	const sqlite = new Database(':memory:');
	try {
		await git(projectDir, 'init');
		await git(projectDir, 'config', 'user.email', 'test@example.com');
		await git(projectDir, 'config', 'user.name', 'Test');
		writeFileSync(join(projectDir, 'README.md'), 'base\n');
		await git(projectDir, 'add', '.');
		await git(projectDir, 'commit', '-m', 'base');
		migrateWebDatabase(sqlite);
		sqlite.run(
			'INSERT INTO pipeline_sessions (id, parameters_json, project_name, project_path, recipe_id, recipe_name, started_at, status, total_steps, current_step_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
			[SESSION_ID, '{}', 'example', projectDir, 'recipe', 'Recipe', 500, 'running', 1, 0],
		);
		const { db } = wrapWebDatabase(sqlite);
		const execute = (command: string, containment?: (required: boolean) => StepContainment) => {
			const shell = new ShellCommandRunner({
				activeShellProcesses: new Map(),
				...(containment === undefined ? {} : { containment }),
				getAllowedRoots: () => [projectDir],
			});
			const handler = new ShellStepHandler({ shell });
			const config: Record<string, RecipeConfigValue> = { command };
			return executeStep(
				{
					autoFix: {} as AutoFixRunner,
					catalog: { findSkill: async () => undefined },
					dispatcher: {
						dispatch: (_step: unknown, given: typeof config, context: never) =>
							handler.handle(given, context),
					} as unknown as StepDispatcher,
					hooks: {} as HookRunner,
					lifecycle: lifecycle(db),
					stopFlags: new Set<string>(),
				},
				{ configJson: config, id: 'recipe-step-1', name: 'Shell', stepType: 'shell' },
				{
					depth: 0,
					displayOrder: 0,
					initiator: 'operator',
					launcher: TEST_LAUNCHER,
					lineage: [],
					metadataOnly: true,
					parameters: {},
					projectDir,
					sessionId: SESSION_ID,
				},
				1,
			);
		};
		await run({ db, execute, projectDir });
	} finally {
		sqlite.close();
		await removeTempTree(projectDir);
	}
}

allowProcessStops();

describe('a metadata-only shell step through executeStep', () => {
	test('a delayed writer outside .aidd/ is stopped before the step completes', async () => {
		await withPipeline(async ({ db, execute, projectDir }) => {
			const late = join(projectDir, 'late.txt').replaceAll('\\', '/');
			mkdirSync(join(projectDir, '.aidd'), { recursive: true });
			writeFileSync(
				join(projectDir, '.aidd', 'spawn.ts'),
				[
					`const child = Bun.spawn([${JSON.stringify(bunPath)}, '-e', ${JSON.stringify(
						`await Bun.sleep(1500); await Bun.write(${JSON.stringify(late)}, 'late');`,
					)}], { detached: true, stdio: ['ignore', 'ignore', 'ignore'] });`,
					'child.unref();',
					"console.log('spawned', child.pid);",
				].join('\n'),
			);
			const outcome = await execute(`"${bunPath}" .aidd/spawn.ts`);
			const rows = await db.select().from(pipelineStepResults);
			const pid = Number(/spawned (\d+)/.exec(rows[0]?.outputSummary ?? '')?.[1]);
			const reportedAt = Date.now();
			try {
				expect(outcome.ok).toBe(true);
				expect(rows[0]?.status).toBe('completed');
				await Bun.sleep(2_500);
				expect(existsSync(late)).toBe(false);
			} finally {
				if (Number.isInteger(pid) && isProcessAlive(pid))
					await stopReported(pid, reportedAt);
			}
		});
	});

	test('containment that cannot be confirmed records a failed step', async () => {
		await withPipeline(async ({ db, execute }) => {
			const outcome = await execute('echo looks-fine', () => ({
				attach: () => {},
				prepare: async (command) => ({ argv: command }),
				settle: async () => ({ error: 'the job object could not be queried' }),
			}));
			const rows = await db.select().from(pipelineStepResults);
			expect(outcome.ok).toBe(false);
			expect(rows[0]?.status).toBe('failed');
			expect(rows[0]?.errorMessage).toContain('could not be confirmed finished');
		});
	});
});
