import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import type { ScheduledTaskTarget } from 'aidd-shared/contracts/scheduled-tasks';

import { canonicalProjectPath } from '../../backend/src/paths.ts';
import {
	exists,
	noProjectHarness,
	type NoProjectHarness,
	settled,
} from './_helpers/no-project-harness.ts';
import { insertScheduledExecution } from './_helpers/scheduled-execution.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// scheduled-tasks, final block #14 and #20: a scheduled occurrence with
// no project works in <web data dir>/scheduled-no-project, decided from the server-set execution
// id, even where web.allowedRoots leaves aidd's data directory out. Every launch here goes through
// the real dispatcher, run launcher and pipeline executor, with a fake CLI that writes fixed.txt
// into the directory it was given.

type Harness = NoProjectHarness;
const disposals: (() => Promise<void>)[] = [];

afterEach(async () => {
	for (const dispose of disposals.splice(0)) await dispose();
});

async function harness(): Promise<Harness> {
	const h = await noProjectHarness();
	disposals.push(h.dispose);
	return h;
}

async function dispatchNone(
	h: Harness,
	target: ScheduledTaskTarget,
	scope: 'explicit' | 'none' = 'none',
) {
	const executionId = insertScheduledExecution(h.sqlite, scope);
	// A project is named on purpose: scope none ignores it, and scope explicit runs there.
	const result = await h.dispatcher.dispatch({
		executionId,
		launcher: TEST_LAUNCHER,
		projectPaths: [h.project],
		scope,
		target,
		trigger: 'manual',
	});
	expect(result.errors).toEqual([]);
	expect(result.children).toHaveLength(1);
	return result.children[0]?.id ?? '';
}

describe('a scheduled occurrence with no project, outside every root', () => {
	test('a directive runs in the no-project directory and leaves the root alone', async () => {
		const h = await harness();
		const runId = await dispatchNone(h, {
			executionIntent: 'review-only',
			prompt: 'Summarize the fleet.',
			type: 'directive',
		});
		const run = await settled(
			() => h.runService.getRun(runId),
			(row) => row.status !== 'queued' && row.status !== 'running',
		);
		expect(run.projectPath).toBe(h.own);
		expect(run.status).toBe('completed');
		expect(await readFile(join(h.own, 'fixed.txt'), 'utf8')).toBe('fixed');
		expect(await exists(join(h.fleet, '.aidd'))).toBe(false);
		expect(await exists(join(h.project, 'fixed.txt'))).toBe(false);
	});

	test('a recipe runs its managed step, pre-hook, shell step and auto-fix there', async () => {
		const h = await harness();
		await h.recipeService.writeRecipe({
			id: 'fleet_sweep',
			name: 'Fleet sweep',
			parameters: [],
			steps: [
				{
					configJson: { maxIterations: 1, prompt: 'sweep' },
					id: 'fleet_sweep_1',
					name: 'Managed run',
					stepType: 'aidd-cli',
				},
				{
					configJson: { command: 'printf shell > shell-output.txt' },
					id: 'fleet_sweep_2',
					name: 'Shell',
					preHookJson: { command: 'printf hook > hook-output.txt' },
					stepType: 'shell',
				},
			],
		});
		const sessionId = await dispatchNone(h, {
			applyChanges: false,
			recipeId: 'fleet_sweep',
			type: 'recipe',
		});
		const report = await settled(
			() => h.pipelineService.getReport(sessionId),
			(value) => !['queued', 'running'].includes(value.session.status),
		);
		expect(report.session.status).toBe('completed');
		expect(report.session.projectPath).toBe(h.own);
		const managed = await h.runService.getRun(report.stepResults[0]?.runId ?? '');
		expect(managed?.projectPath).toBe(h.own);
		expect(await readFile(join(h.own, 'shell-output.txt'), 'utf8')).toBe('shell');
		expect(await readFile(join(h.own, 'hook-output.txt'), 'utf8')).toBe('hook');
		expect(await exists(join(h.fleet, '.aidd'))).toBe(false);
	});

	test('a skill runs there through its synthetic recipe', async () => {
		const h = await harness();
		const sessionId = await dispatchNone(h, {
			args: '',
			executionIntent: 'review-only',
			skillId: 'fleet-sweep',
			type: 'skill',
		});
		const report = await settled(
			() => h.pipelineService.getReport(sessionId),
			(value) => !['queued', 'running'].includes(value.session.status),
		);
		expect(report.session.status).toBe('completed');
		expect(report.session.projectPath).toBe(h.own);
		const run = await h.runService.getRun(report.stepResults[0]?.runId ?? '');
		expect(run?.projectPath).toBe(h.own);
		expect(await exists(join(h.fleet, '.aidd'))).toBe(false);
	});

	// The fix of a failing shell step, in an occurrence of the given scope.
	async function autoFixRun(h: Harness, scope: 'explicit' | 'none') {
		await h.recipeService.writeRecipe({
			id: 'needs_fix',
			name: 'Needs fix',
			parameters: [],
			steps: [
				{
					configJson: { command: 'test -f fixed.txt' },
					id: 'needs_fix_1',
					name: 'Check',
					onFailure: 'auto-fix',
					stepType: 'shell',
				},
			],
		});
		const sessionId = await dispatchNone(
			h,
			{ applyChanges: true, recipeId: 'needs_fix', type: 'recipe' },
			scope,
		);
		const report = await settled(
			() => h.pipelineService.getReport(sessionId),
			(value) => !['queued', 'running'].includes(value.session.status),
		);
		expect(report.session.status).toBe('completed');
		// The recipe's only step is a shell step, so the one managed result is the fix.
		const fix = report.stepResults.find((step) => step.stepType === 'aidd-cli');
		return { fixRun: await h.runService.getRun(fix?.runId ?? ''), report };
	}

	test('a failing shell step is auto-fixed by a run in the same directory', async () => {
		const h = await harness();
		const { fixRun, report } = await autoFixRun(h, 'none');
		expect(fixRun?.projectPath).toBe(h.own);
		expect(fixRun?.scheduledTaskExecutionId).toBe(report.session.scheduledTaskExecutionId);
	});

	test('a fix in an occurrence with a project stays unlinked from it, as before', async () => {
		const h = await harness();
		const { fixRun, report } = await autoFixRun(h, 'explicit');
		expect(report.session.scheduledTaskExecutionId).not.toBeNull();
		expect(fixRun?.projectPath).toBe(canonicalProjectPath(h.project));
		expect(fixRun?.scheduledTaskExecutionId).toBeNull();
	});

	test('a shell step that names another directory outside the roots is still refused', async () => {
		const h = await harness();
		await h.recipeService.writeRecipe({
			id: 'escape',
			name: 'Escape',
			parameters: [],
			steps: [
				{
					configJson: { command: 'printf x > x.txt', cwd: join(h.own, 'nested') },
					id: 'escape_1',
					name: 'Escape',
					stepType: 'shell',
				},
			],
		});
		const sessionId = await dispatchNone(h, {
			applyChanges: false,
			recipeId: 'escape',
			type: 'recipe',
		});
		const report = await settled(
			() => h.pipelineService.getReport(sessionId),
			(value) => !['queued', 'running'].includes(value.session.status),
		);
		expect(report.session.status).toBe('failed');
		expect(report.stepResults[0]?.errorMessage).toBe('Shell step cwd is outside allowed roots');
	});
});

describe('every other launch keeps both guards', () => {
	const directive = (projectDir: string) => ({
		maxIterations: 1,
		mode: 'directive' as const,
		projectDir,
		prompt: 'x',
	});

	test('the no-project directory named without a scope-none execution is refused', async () => {
		const h = await harness();
		await mkdir(h.own, { recursive: true });
		await h.recipeService.writeRecipe({
			id: 'noop',
			name: 'Noop',
			parameters: [],
			steps: [
				{ configJson: { command: 'true' }, id: 'noop_1', name: 'Noop', stepType: 'shell' },
			],
		});
		const projectScoped = insertScheduledExecution(h.sqlite, 'all');
		const outside = /outside allowed roots/u;
		await expect(
			h.runService.launchRun(directive(h.own), {
				initiator: 'operator',
				launcher: TEST_LAUNCHER,
			}),
		).rejects.toThrow(outside);
		await expect(
			h.runService.launchRun(directive(h.own), {
				initiator: 'automatic',
				launcher: TEST_LAUNCHER,
				scheduledTaskExecutionId: projectScoped,
			}),
		).rejects.toThrow(outside);
		await expect(
			h.pipelineService.launchRecipe({
				initiator: 'operator',
				launcher: TEST_LAUNCHER,
				projectDir: h.own,
				recipeId: 'noop',
			}),
		).rejects.toThrow(outside);
		await expect(
			h.pipelineService.launchRecipe({
				initiator: 'automatic',
				launcher: TEST_LAUNCHER,
				projectDir: h.own,
				recipeId: 'noop',
				scheduledTaskExecutionId: projectScoped,
			}),
		).rejects.toThrow(outside);
	});

	test('a bare root named as the project is still refused', async () => {
		const h = await harness();
		await expect(
			h.runService.launchRun(directive(h.fleet), {
				initiator: 'operator',
				launcher: TEST_LAUNCHER,
			}),
		).rejects.toThrow(/project root/u);
		expect(await exists(join(h.fleet, '.aidd'))).toBe(false);
	});
});
