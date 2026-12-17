import { describe, expect, test } from 'bun:test';
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { parseArgs } from 'aidd-shared/args/index';
import { defaultWebConfig, type ResolvedConfig } from 'aidd-shared/config';
import { FileAiddStore } from 'aidd-shared/metadata/store';

import type { RecipeDefinition, RecipeStepDefinition } from '../../backend/src/types.ts';
import type { RunWaiter } from '../../backend/src/services/pipeline/runWaiter.ts';
import type { SessionLifecycle } from '../../backend/src/services/pipeline/sessionLifecycle.ts';
import type { FakeRunRow } from './_helpers/pipeline-stop-harness.ts';

import { resolveInFlightStep } from '../../backend/src/services/pipeline/inFlightStepResolver.ts';
import { createModeHandler } from '../../cli/src/modes/factory.ts';
import { resolveRunPlan } from '../../cli/src/plan/resolve.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { makeStopHarness, waitFor } from './_helpers/pipeline-stop-harness.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// The lockstep Director pick on 2026-11-23 (pipe_1795438951264_078b21ac) retried a step whose run
// had stopped for an owner decision; the retry spent six more minutes and stopped the same way.

const config: ResolvedConfig = {
	cli: 'native',
	dirtyTreeThreshold: 50,
	idleNudgeTimeoutSeconds: 600,
	idleTimeoutSeconds: 900,
	maxConsecutiveTimeoutRetries: 2,
	maxIterations: 10,
	noClean: false,
	noWorkBackoffMs: 0,
	preflightDoctor: false,
	quitOnAbort: 0,
	rateLimitBackoffSeconds: 300,
	rateLimitBufferSeconds: 60,
	reasoningEffort: 'low',
	timeoutSeconds: 3600,
	web: defaultWebConfig,
};

/** A run end, plus the fields aidd writes to that run's own ledger line, when it writes one. */
// nullRow puts a JSON null line ahead of the run's own, as a damaged ledger can hold.
type Outcome = { ledger?: Record<string, unknown>; nullRow?: true } & Partial<FakeRunRow>;

const guardText = 'consolidation_guard: this run removed 1 finding(s)';
const guardLedger = {
	consolidationGuardViolations: [{ directory: 'remediation-x', kind: 'removed' }],
};

/** What the CLI records for each kind of run end the pipeline can see. */
const outcomes = {
	askedUser: { exitCode: 0, status: 'completed', stopReason: 'blocked_needs_user_input' },
	blocked: { exitCode: 1, status: 'failed', stopReason: 'blocked' },
	consolidationGuard: {
		exitCode: 79,
		ledger: guardLedger,
		status: 'failed',
		stopReason: 'exit_error',
		summary: `x; ${guardText}`,
	},
	// The guard keeps a timeout's own code beside its finding: only its ledger field says so.
	consolidationGuardTimedOut: {
		exitCode: 124,
		ledger: guardLedger,
		status: 'failed',
		stopReason: 'exit_error',
		summary: `wall-clock budget exhausted; ${guardText}`,
	},
	// An ordinary failure whose agent wrote the guard's words: no ledger field, so it is retried.
	guardTextFromAgent: {
		exitCode: 1,
		ledger: {},
		status: 'failed',
		stopReason: 'exit_error',
		summary: `Agent: I made sure no ${guardText}`,
	},
	consolidationGuardAfterNullRow: {
		exitCode: 79,
		ledger: guardLedger,
		nullRow: true,
		status: 'failed',
		stopReason: 'exit_error',
	},
	completedAfterNullRow: {
		exitCode: 0,
		ledger: {},
		nullRow: true,
		status: 'completed',
		stopReason: 'completed',
	},
	timedOut: {
		exitCode: 124,
		status: 'failed',
		stopReason: 'exit_error',
		summary: 'wall-clock budget exhausted',
	},
	exitError: { exitCode: 1, status: 'failed', stopReason: 'exit_error' },
	needsPerson: { exitCode: 1, status: 'failed', stopReason: 'blocked_needs_user_input' },
} satisfies Record<string, Outcome>;

type Harness = Awaited<ReturnType<typeof makeStopHarness>>;

async function withHarness(body: (harness: Harness) => Promise<void>) {
	const workspace = await testTempDir('aidd-person-needed-');
	const harness = await makeStopHarness(workspace);
	try {
		await body(harness);
	} finally {
		harness.dispose();
		await removeTempTree(workspace);
	}
}

function oneStep(
	id: string,
	step: Partial<RecipeStepDefinition>,
): Omit<RecipeDefinition, 'parameters'> {
	return {
		id,
		name: id,
		steps: [
			{
				configJson: { prompt: 'Do the work.' },
				id: 'work',
				name: 'Work',
				retryCount: 1,
				stepType: 'aidd-cli',
				...step,
			},
		],
	};
}

/**
 * Launches a one-step recipe and ends every run it starts with `outcome`, until the session ends.
 * An outcome with `ledger` also gets its own line in a project's run ledger, as the CLI writes it.
 * @returns The number of runs the step dispatched, and the session's final status.
 */
async function runToEnd(
	harness: Harness,
	recipe: Omit<RecipeDefinition, 'parameters'>,
	{ ledger, nullRow, ...outcome }: Outcome,
) {
	const projectDir = ledger ? await testTempDir('aidd-person-needed-ledger-') : undefined;
	try {
		if (projectDir) await mkdir(join(projectDir, '.aidd'), { recursive: true });
		const launched = await harness.launch(recipe);
		const ended = new Set<string>();
		await waitFor(async () => {
			for (const [id, run] of harness.runs.runs) {
				if (ended.has(id) || run.row.status !== 'running') continue;
				if (projectDir) {
					const line = `${nullRow ? 'null\n' : ''}${JSON.stringify({ runId: id, ...ledger })}\n`;
					await appendFile(join(projectDir, '.aidd', 'runs.jsonl'), line);
				}
				harness.runs.finish(
					id,
					projectDir ? { ...outcome, projectPath: projectDir } : outcome,
				);
				ended.add(id);
			}
			const status = (await harness.session(launched.id))?.status;
			return status === 'completed' || status === 'failed';
		}, `session ${recipe.id} to end`);
		return {
			rows: await harness.steps(launched.id),
			runs: harness.runs.runs.size,
			status: (await harness.session(launched.id))?.status,
		};
	} finally {
		if (projectDir) await removeTempTree(projectDir);
	}
}

describe('the CLI records a needs-a-person result as its own stop', () => {
	test('only needsPerson:true maps to a failed blocked_needs_user_input run', async () => {
		const workspace = await testTempDir('aidd-person-needed-cli-');
		try {
			const projectDir = join(workspace, 'project');
			await mkdir(join(projectDir, '.aidd', 'features'), { recursive: true });
			const args = ['--project-dir', projectDir, '--cli', 'native', '--prompt', 'Decide.'];
			const mode = createModeHandler(resolveRunPlan(parseArgs(args), config));
			const context = { projectDir, store: new FileAiddStore(projectDir) };
			const selectedWork = await mode.selectWork(context);
			const run = {
				events: [],
				exitCode: 0,
				filesModified: [],
				selectedWork,
				transcript: '',
			};
			const result = async (structuredResult: Record<string, unknown>) =>
				(await mode.processResult(context, { ...run, structuredResult })).fatal;

			expect(
				await result({
					directiveCompleted: false,
					needsPerson: true,
					reason: 'Owner decision',
				}),
			).toEqual({ exitCode: 1, stopReason: 'blocked_needs_user_input' });
			expect(await result({ directiveCompleted: false, reason: 'Tests still fail' })).toEqual(
				{
					exitCode: 1,
					stopReason: 'blocked',
				},
			);
			// The reason text is never read to decide it.
			expect(
				await result({
					directiveCompleted: false,
					reason: 'needsPerson: true; ask Phillip',
				}),
			).toEqual({ exitCode: 1, stopReason: 'blocked' });
			expect(
				await result({ directiveCompleted: false, needsPerson: 'yes', reason: 'Unclear' }),
			).toEqual({ exitCode: 1, stopReason: 'blocked' });
		} finally {
			await removeTempTree(workspace);
		}
	});
});

describe('a pipeline step that stopped for a person is not retried', () => {
	test('a needsPerson run is dispatched once and its step fails', async () => {
		await withHarness(async (harness) => {
			const end = await runToEnd(harness, oneStep('person', {}), outcomes.needsPerson);
			expect(end.runs).toBe(1);
			expect(end.status).toBe('failed');
			expect(end.rows.map((row) => [row.attemptNumber, row.status, row.runId])).toEqual([
				[1, 'failed', 'run_1'],
			]);
			expect(harness.runs.runs.get('run_1')?.row.stopReason).toBe('blocked_needs_user_input');
		});
	});

	test('onFailure continue still applies to it', async () => {
		await withHarness(async (harness) => {
			const recipe = oneStep('person_continue', { onFailure: 'continue' });
			recipe.steps.push({
				configJson: { prompt: 'Then this.' },
				id: 'next',
				name: 'Next',
				stepType: 'aidd-cli',
			});
			const end = await runToEnd(harness, recipe, outcomes.needsPerson);
			// The session carried on to the next step, and neither step was retried.
			expect(end.rows.map((row) => [row.stepName, row.status, row.runId])).toEqual([
				['Work', 'failed', 'run_1'],
				['Next', 'failed', 'run_2'],
			]);
			expect(end.runs).toBe(2);
		});
	});

	test('a consolidation-guard stop (exit 79) is dispatched once, with no auto-fix', async () => {
		await withHarness(async (harness) => {
			const recipe = oneStep('guard', { onFailure: 'auto-fix' });
			const end = await runToEnd(harness, recipe, outcomes.consolidationGuard);
			expect([end.runs, end.status, end.rows.length]).toEqual([1, 'failed', 1]);
		});
	});

	for (const onFailure of [undefined, 'auto-fix'] as const) {
		test(`a guard finding that kept a timeout exit 124 is dispatched once (${onFailure ?? 'retry'})`, async () => {
			await withHarness(async (harness) => {
				const recipe = oneStep('guard_timeout', onFailure ? { onFailure } : {});
				const end = await runToEnd(harness, recipe, outcomes.consolidationGuardTimedOut);
				expect([end.runs, end.status, end.rows.length]).toEqual([1, 'failed', 1]);
			});
		});
	}

	// Control: the same timeout without the guard's finding is an ordinary, retried failure.
	test('a plain timeout exit 124 is still retried', async () => {
		await withHarness(async (harness) => {
			const end = await runToEnd(harness, oneStep('plain_timeout', {}), outcomes.timedOut);
			expect(end.runs).toBe(2);
		});
	});

	// A JSON null line elsewhere in the ledger neither fails a completed step nor hides a guard stop.
	test('a completed step stays ok with a null row in the ledger', async () => {
		await withHarness(async (harness) => {
			const recipe = oneStep('null_row_ok', {});
			const end = await runToEnd(harness, recipe, outcomes.completedAfterNullRow);
			expect([end.runs, end.status, end.rows.map((row) => row.status)]).toEqual([
				1,
				'completed',
				['completed'],
			]);
		});
	});

	test('a guard stop behind a null row is still dispatched once', async () => {
		await withHarness(async (harness) => {
			const recipe = oneStep('null_row_guard', {});
			const end = await runToEnd(harness, recipe, outcomes.consolidationGuardAfterNullRow);
			expect([end.runs, end.status, end.rows.length]).toEqual([1, 'failed', 1]);
		});
	});

	// The summary carries the agent's words, so the guard's text in it decides nothing.
	for (const onFailure of [undefined, 'auto-fix'] as const) {
		test(`an agent summary quoting the guard is still an ordinary failure (${onFailure ?? 'retry'})`, async () => {
			await withHarness(async (harness) => {
				const recipe = oneStep('agent_text', onFailure ? { onFailure } : {});
				const end = await runToEnd(harness, recipe, outcomes.guardTextFromAgent);
				expect(end.runs).toBe(2);
			});
		});
	}

	test('an auto-fix step launches no remediation for it', async () => {
		await withHarness(async (harness) => {
			const recipe = oneStep('person_autofix', { onFailure: 'auto-fix' });
			const end = await runToEnd(harness, recipe, outcomes.needsPerson);
			expect(end.runs).toBe(1);
			expect(end.rows.map((row) => [row.attemptKind, row.status])).toEqual([
				['ordinary', 'failed'],
			]);
		});
	});

	// Regression control: this path already completed its step on the code before the fix.
	test('a run the CLI classified as asking the user with exit 0 stays an ok step', async () => {
		await withHarness(async (harness) => {
			const end = await runToEnd(harness, oneStep('asked', {}), outcomes.askedUser);
			expect(end.runs).toBe(1);
			expect(end.status).toBe('completed');
			expect(end.rows.map((row) => row.status)).toEqual(['completed']);
		});
	});

	test('a plain blocked run is still retried', async () => {
		await withHarness(async (harness) => {
			const end = await runToEnd(harness, oneStep('blocked', {}), outcomes.blocked);
			expect(end.runs).toBe(2);
			expect(end.rows.map((row) => [row.attemptNumber, row.status])).toEqual([
				[1, 'failed'],
				[2, 'failed'],
			]);
		});
	});

	test('a run that exited 1 with no result is still retried', async () => {
		await withHarness(async (harness) => {
			const end = await runToEnd(harness, oneStep('exit_error', {}), outcomes.exitError);
			expect(end.runs).toBe(2);
		});
	});
});

describe('a resumed person-needed step', () => {
	function resume(onFailure: RecipeStepDefinition['onFailure']) {
		const completed: string[] = [];
		const waited: string[] = [];
		const lifecycle = {
			completeStep: async (input: { status: string }) => {
				completed.push(input.status);
			},
		} as unknown as SessionLifecycle;
		const runWaiter = {
			outputForRun: async () => '',
			waitForRun: async (runId: string) => {
				waited.push(runId);
				return {
					aiSummary: null,
					completedAt: 900,
					errorMessage: null,
					summary: 'Owner decision',
					...outcomes.needsPerson,
				};
			},
		} as unknown as RunWaiter;
		const step: RecipeStepDefinition = {
			configJson: {},
			id: 'work',
			name: 'Work',
			retryCount: 1,
			stepType: 'aidd-cli',
			...(onFailure === undefined ? {} : { onFailure }),
		};
		const inFlight = {
			action: 're-attach' as const,
			resultId: 'row_1',
			runId: 'run_1',
			sequenceNumber: 1,
			startedAt: 800,
			stepIndex: 0,
			stepType: 'aidd-cli',
		};
		return {
			completed,
			result: resolveInFlightStep({ lifecycle, runWaiter }, step, inFlight, {
				projectDir: 'd:/applications/example',
				sessionId: 'pipe_resume',
			}),
			waited,
		};
	}

	test('is terminalized once from its recorded run and never dispatched again', async () => {
		const stop = resume(undefined);
		expect(await stop.result).toEqual({
			errorMessage: 'Owner decision',
			ok: false,
			stopped: false,
		});
		expect(stop.waited).toEqual(['run_1']);
		expect(stop.completed).toEqual(['failed']);
		const carryOn = resume('continue');
		expect((await carryOn.result).ok).toBe(true);
	});
});
