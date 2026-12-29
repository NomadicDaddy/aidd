import type { RunLauncher } from 'aidd-shared/contracts/launcher';

import { describe, expect, test } from 'bun:test';

import type { AuditService } from '../../backend/src/services/auditService.ts';
import type { DirectiveLaunchService } from '../../backend/src/services/directiveLaunchService.ts';
import type { PipelineService } from '../../backend/src/services/pipelineService.ts';
import type { SkillLaunchService } from '../../backend/src/services/skillLaunchService.ts';

import { ProjectBusyError, RecordRefusedError } from '../../backend/src/services/errors.ts';
import { ScheduledTaskDispatcher } from '../../backend/src/services/scheduled/dispatch.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// What ScheduledTaskService passes: aidd's own no-project directory (scheduled/noProjectDir.ts).
const NO_PROJECT_DIR = 'D:/applications/aidd/data/scheduled-no-project';

function dispatcher(input: {
	audit?: AuditService;
	directive?: DirectiveLaunchService;
	pipeline?: PipelineService;
	skill?: SkillLaunchService;
}) {
	return new ScheduledTaskDispatcher(
		input.audit ??
			({
				launchAuditsForPaths: async () => ({ failures: [], runIds: [] }),
			} as unknown as AuditService),
		input.pipeline ??
			({
				launchRecipe: async () => ({ id: 'session', status: 'queued' }),
			} as unknown as PipelineService),
		input.skill ??
			({
				launchSkill: async () => ({ id: 'skill-session', status: 'queued' }),
			} as unknown as SkillLaunchService),
		input.directive ??
			({
				launchDirective: async () => ({ id: 'directive-run' }),
			} as unknown as DirectiveLaunchService),
		() => NO_PROJECT_DIR,
	);
}

describe('scheduled target dispatch', () => {
	test('fans recipe projects out sequentially and keeps partial launch failures', async () => {
		const calls: {
			executionId: string | undefined;
			projectDir: string;
			source: string | undefined;
		}[] = [];
		const pipeline = {
			launchRecipe: async (input: {
				projectDir: string;
				scheduledTaskExecutionId?: string;
				source?: string;
			}) => {
				calls.push({
					executionId: input.scheduledTaskExecutionId,
					projectDir: input.projectDir,
					source: input.source,
				});
				if (input.projectDir === 'D:/two') throw new Error('run ceiling reached');
				return { id: `session-${calls.length}`, status: 'queued' };
			},
		} as unknown as PipelineService;
		const result = await dispatcher({ pipeline }).dispatch({
			executionId: 'execution',
			launcher: TEST_LAUNCHER,
			projectPaths: ['D:/one', 'D:/two', 'D:/three'],
			scope: 'all',
			target: { applyChanges: true, recipeId: 'recipe', type: 'recipe' },
			trigger: 'scheduled',
		});

		expect(calls.map((call) => call.projectDir)).toEqual(['D:/one', 'D:/two', 'D:/three']);
		expect(calls.every((call) => call.source === 'scheduled')).toBe(true);
		expect(calls.every((call) => call.executionId === 'execution')).toBe(true);
		expect(result.children.map((child) => child.projectPath)).toEqual(['D:/one', 'D:/three']);
		expect(result.errors[0]).toContain('D:/two: run ceiling reached');
	});

	// A project already busy with another session or run is left alone by design. When that is the
	// only reason nothing started, the occurrence is a skip, not a failure.
	test('an occurrence whose only project is busy is skipped, not failed', async () => {
		const pipeline = {
			launchRecipe: async () => {
				throw new ProjectBusyError('demo already has an active pipeline session (ps_a)');
			},
		} as unknown as PipelineService;
		const result = await dispatcher({ pipeline }).dispatch({
			executionId: 'execution',
			launcher: TEST_LAUNCHER,
			projectPaths: ['D:/demo'],
			scope: 'all',
			target: { applyChanges: true, recipeId: 'recipe', type: 'recipe' },
			trigger: 'scheduled',
		});

		expect(result.children).toEqual([]);
		expect(result.errors).toEqual([]);
		expect(result.skipped).toBe('D:/demo: demo already has an active pipeline session (ps_a)');
	});

	// A record that can't be built now is why nothing started, and the occurrence says so.
	test('an occurrence whose recipe names a refused record is skipped with the reason', async () => {
		const sentence = "Record 'export' is already completed.";
		const pipeline = {
			launchRecipe: async () => {
				throw new RecordRefusedError(sentence, 'export');
			},
		} as unknown as PipelineService;
		const result = await dispatcher({ pipeline }).dispatch({
			executionId: 'execution',
			launcher: TEST_LAUNCHER,
			projectPaths: ['D:/demo'],
			scope: 'all',
			target: { applyChanges: true, recipeId: 'recipe', type: 'recipe' },
			trigger: 'scheduled',
		});

		expect(result.children).toEqual([]);
		expect(result.errors).toEqual([]);
		expect(result.skipped).toBe(`D:/demo: ${sentence}`);
	});

	test('a busy project beside a started one is reported, and the rest still run', async () => {
		const pipeline = {
			launchRecipe: async (input: { projectDir: string }) => {
				if (input.projectDir === 'D:/busy')
					throw new ProjectBusyError('busy has an active run');
				return { id: 'session', status: 'queued' };
			},
		} as unknown as PipelineService;
		const result = await dispatcher({ pipeline }).dispatch({
			executionId: 'execution',
			launcher: TEST_LAUNCHER,
			projectPaths: ['D:/busy', 'D:/free'],
			scope: 'all',
			target: { applyChanges: true, recipeId: 'recipe', type: 'recipe' },
			trigger: 'scheduled',
		});

		expect(result.children.map((child) => child.projectPath)).toEqual(['D:/free']);
		expect(result.errors).toEqual(['D:/busy: busy has an active run']);
		expect(result.skipped).toBeUndefined();
	});

	test('carries skill arguments, intent, overrides, and provenance', async () => {
		let received: Record<string, unknown> = {};
		const skill = {
			launchSkill: async (input: Record<string, unknown>) => {
				received = input;
				return { id: 'skill-session', status: 'queued' };
			},
		} as unknown as SkillLaunchService;
		const result = await dispatcher({ skill }).dispatch({
			executionId: 'execution',
			launcher: TEST_LAUNCHER,
			projectPaths: ['D:/project'],
			scope: 'explicit',
			target: {
				args: '--include-completed',
				executionIntent: 'review-only',
				launchTarget: { backend: 'codex', model: 'gpt-5' },
				skillId: 'diary-entry',
				type: 'skill',
			},
			trigger: 'scheduled',
		});
		expect(received).toMatchObject({
			args: '--include-completed',
			backend: 'codex',
			executionIntent: 'review-only',
			model: 'gpt-5',
			scheduledTaskExecutionId: 'execution',
			source: 'scheduled',
		});
		expect(result.children).toEqual([
			{ id: 'skill-session', projectPath: 'D:/project', status: 'queued', type: 'session' },
		]);
	});

	test('launches a directive per project and records each as a run child', async () => {
		const received: Record<string, unknown>[] = [];
		const directive = {
			launchDirective: async (input: Record<string, unknown>) => {
				received.push(input);
				return { id: `directive-run-${received.length}` };
			},
		} as unknown as DirectiveLaunchService;
		const result = await dispatcher({ directive }).dispatch({
			executionId: 'execution',
			launcher: TEST_LAUNCHER,
			projectPaths: ['D:/one', 'D:/two'],
			scope: 'all',
			target: {
				executionIntent: 'apply-changes',
				launchTarget: { backend: 'codex', model: 'gpt-5', reasoningEffort: 'high' },
				prompt: 'Fix the failing lint rules.',
				type: 'directive',
			},
			trigger: 'scheduled',
		});
		expect(received).toHaveLength(2);
		expect(received[0]).toMatchObject({
			backend: 'codex',
			executionIntent: 'apply-changes',
			initiator: 'automatic',
			model: 'gpt-5',
			projectDir: 'D:/one',
			prompt: 'Fix the failing lint rules.',
			reasoningEffort: 'high',
			scheduledTaskExecutionId: 'execution',
			source: 'scheduled',
		});
		expect(result.children).toEqual([
			{ id: 'directive-run-1', projectPath: 'D:/one', status: 'running', type: 'run' },
			{ id: 'directive-run-2', projectPath: 'D:/two', status: 'running', type: 'run' },
		]);
		expect(result.errors).toEqual([]);
	});

	test('keeps a failed directive launch as a per-project error', async () => {
		const directive = {
			launchDirective: async () => {
				throw new Error('run ceiling reached');
			},
		} as unknown as DirectiveLaunchService;
		const result = await dispatcher({ directive }).dispatch({
			executionId: 'execution',
			launcher: TEST_LAUNCHER,
			projectPaths: ['D:/one'],
			scope: 'explicit',
			target: {
				executionIntent: 'review-only',
				prompt: 'Report on the backlog.',
				type: 'directive',
			},
			trigger: 'manual',
		});
		expect(result.children).toEqual([]);
		expect(result.errors).toEqual(['D:/one: run ceiling reached']);
	});

	test('launches a no-project directive once from the no-project directory', async () => {
		const dirs: string[] = [];
		const directive = {
			launchDirective: async (input: { projectDir: string }) => {
				dirs.push(input.projectDir);
				return { id: 'fleet-directive-run' };
			},
		} as unknown as DirectiveLaunchService;
		const result = await dispatcher({ directive }).dispatch({
			executionId: 'execution',
			launcher: TEST_LAUNCHER,
			// The runtime resolves nothing for this scope, but a stray path must not fan it out:
			// an instruction that reads the whole fleet would run once per repository.
			projectPaths: ['D:/one', 'D:/two'],
			scope: 'none',
			target: {
				executionIntent: 'review-only',
				prompt: 'Review every repository log written in the past day.',
				type: 'directive',
			},
			trigger: 'scheduled',
		});
		expect(dirs).toEqual([NO_PROJECT_DIR]);
		expect(result.children).toEqual([
			{ id: 'fleet-directive-run', projectPath: null, status: 'running', type: 'run' },
		]);
		expect(result.errors).toEqual([]);
	});

	test('records audit run children and project-level failures', async () => {
		const audit = {
			launchAuditsForPaths: async () => ({
				failures: ['D:/project: unavailable'],
				runIds: ['run-1'],
			}),
		} as unknown as AuditService;
		const result = await dispatcher({ audit }).dispatch({
			executionId: 'execution',
			launcher: TEST_LAUNCHER,
			projectPaths: ['D:/project'],
			scope: 'explicit',
			target: { auditAll: true, auditNames: [], review: true, type: 'audit' },
			trigger: 'scheduled',
		});
		expect(result).toEqual({
			children: [{ id: 'run-1', projectPath: 'D:/project', status: 'running', type: 'run' }],
			errors: ['D:/project: unavailable'],
		});
	});

	test('launches a no-project task once from the no-project directory', async () => {
		const dirs: string[] = [];
		const skill = {
			launchSkill: async (input: { projectDir: string }) => {
				dirs.push(input.projectDir);
				return { id: 'diary-session', status: 'queued' };
			},
		} as unknown as SkillLaunchService;
		const result = await dispatcher({ skill }).dispatch({
			executionId: 'execution',
			launcher: TEST_LAUNCHER,
			// The runtime resolves nothing for this scope, but a stray path must not fan it out.
			projectPaths: ['D:/one', 'D:/two'],
			scope: 'none',
			target: {
				args: '',
				executionIntent: 'apply-changes',
				skillId: 'devdiary-update',
				type: 'skill',
			},
			trigger: 'scheduled',
		});
		expect(dirs).toEqual([NO_PROJECT_DIR]);
		expect(result.children).toEqual([
			{ id: 'diary-session', projectPath: null, status: 'queued', type: 'session' },
		]);
	});

	test('reports a no-project failure without a project prefix', async () => {
		const skill = {
			launchSkill: async () => {
				throw new Error('run ceiling reached');
			},
		} as unknown as SkillLaunchService;
		const result = await dispatcher({ skill }).dispatch({
			executionId: 'execution',
			launcher: TEST_LAUNCHER,
			projectPaths: [],
			scope: 'none',
			target: {
				args: '',
				executionIntent: 'apply-changes',
				skillId: 'devdiary-update',
				type: 'skill',
			},
			trigger: 'scheduled',
		});
		expect(result.children).toEqual([]);
		expect(result.errors).toEqual(['run ceiling reached']);
	});
});

describe('scheduled dispatch availability', () => {
	const skillTarget = {
		args: '',
		executionIntent: 'apply-changes',
		skillId: 'devdiary-update',
		type: 'skill',
	} as const;

	test('dispatches a due occurrence without an account or key', async () => {
		const dirs: string[] = [];
		const skill = {
			launchSkill: async (input: { projectDir: string }) => {
				dirs.push(input.projectDir);
				return { id: 'skill-session', status: 'queued' };
			},
		} as unknown as SkillLaunchService;
		const result = await dispatcher({ skill }).dispatch({
			executionId: 'execution',
			launcher: TEST_LAUNCHER,
			projectPaths: ['D:/project'],
			scope: 'explicit',
			target: skillTarget,
			trigger: 'scheduled',
		});
		expect(dirs).toEqual(['D:/project']);
		expect(result).toMatchObject({ errors: [] });
	});

	test('starts an automatic Director cycle without an account or key', async () => {
		const dispatched: string[] = [];
		const dispatcherWithCycle = dispatcher({});
		dispatcherWithCycle.setDirectorCycleLauncher(async (executionId) => {
			dispatched.push(executionId);
			return { cycleId: 'cycle-1' };
		});
		const result = await dispatcherWithCycle.dispatch({
			executionId: 'execution',
			launcher: TEST_LAUNCHER,
			projectPaths: [],
			scope: 'none',
			target: { type: 'director' },
			trigger: 'scheduled',
		});
		expect(dispatched).toEqual(['execution']);
		expect(result.children).toEqual([
			{ id: 'cycle-1', projectPath: null, status: 'running', type: 'cycle' },
		]);
	});

	test('dispatches a catch-up occurrence without an account or key', async () => {
		const dirs: string[] = [];
		const skill = {
			launchSkill: async (input: { projectDir: string }) => {
				dirs.push(input.projectDir);
				return { id: 'skill-session', status: 'queued' };
			},
		} as unknown as SkillLaunchService;
		const result = await dispatcher({ skill }).dispatch({
			executionId: 'execution',
			launcher: TEST_LAUNCHER,
			projectPaths: ['D:/project'],
			scope: 'explicit',
			target: skillTarget,
			trigger: 'catch_up',
		});
		expect(dirs).toEqual(['D:/project']);
		expect(result.children).toEqual([
			{ id: 'skill-session', projectPath: 'D:/project', status: 'queued', type: 'session' },
		]);
		expect(result.errors).toEqual([]);
	});
});

type DispatchInput = Parameters<ScheduledTaskDispatcher['dispatch']>[0];

/**
 * One trigger, one answer, threaded to everything the occurrence starts.
 *
 * The defect these pin: the scheduler correctly recognised a Run now, then dropped the trigger on
 * the way to the launchers, so every run, session, and cycle it started was filed as aidd's own work
 * rather than the operator's. Downstream that reached the suggestion auto-launcher, which trusts
 * the cycle's initiator and would have started follow-on work off the back of a button somebody
 * pressed while watching.
 *
 * These tests keep provenance aligned across all four launch surfaces.
 */
async function provenanceSeenBy(
	target: DispatchInput['target'],
	trigger: DispatchInput['trigger'],
	launcher: RunLauncher = TEST_LAUNCHER,
): Promise<{ initiator?: unknown; launcher?: unknown } | undefined> {
	const seen: { initiator?: unknown; launcher?: unknown }[] = [];
	const captureSession = async (input: { initiator?: unknown; launcher?: unknown }) => {
		seen.push({ initiator: input.initiator, launcher: input.launcher });
		return { id: 'session', status: 'queued' };
	};
	const instance = dispatcher({
		audit: {
			launchAuditsForPaths: async (input: { initiator?: unknown; launcher?: unknown }) => {
				seen.push({ initiator: input.initiator, launcher: input.launcher });
				return { failures: [], runIds: ['run-1'] };
			},
		} as unknown as AuditService,
		pipeline: { launchRecipe: captureSession } as unknown as PipelineService,
		skill: { launchSkill: captureSession } as unknown as SkillLaunchService,
	});
	instance.setDirectorCycleLauncher(async (_executionId, provenance) => {
		seen.push(provenance);
		return { cycleId: 'cycle-1' };
	});
	await instance.dispatch({
		executionId: 'execution',
		launcher,
		projectPaths: ['D:/project'],
		scope: 'explicit',
		target,
		trigger,
	});
	return seen[0];
}

const DISPATCH_TARGETS: { label: string; target: DispatchInput['target'] }[] = [
	{ label: 'the Director cycle', target: { type: 'director' } },
	{ label: 'a recipe', target: { applyChanges: true, recipeId: 'recipe', type: 'recipe' } },
	{
		label: 'a skill',
		target: {
			args: '',
			executionIntent: 'review-only',
			skillId: 'diary-entry',
			type: 'skill',
		},
	},
	{
		label: 'an audit sweep',
		target: { auditAll: true, auditNames: [], review: false, type: 'audit' },
	},
];

describe('the initiator a scheduled occurrence stamps on its work', () => {
	for (const { label, target } of DISPATCH_TARGETS) {
		test(`Run now on ${label} is the operator's work`, async () => {
			expect((await provenanceSeenBy(target, 'manual'))?.initiator).toBe('operator');
		});

		test(`the timer firing on ${label} is aidd's own`, async () => {
			expect((await provenanceSeenBy(target, 'scheduled'))?.initiator).toBe('automatic');
		});

		test(`${label} records the occurrence's launcher`, async () => {
			// The runtime names it: `schedule:<taskId>` for the timer, the caller for Run now. The
			// dispatcher passes it on unchanged to whatever the occurrence starts.
			const timer: RunLauncher = { label: 'schedule:scheduled_task_1', source: 'derived' };
			expect((await provenanceSeenBy(target, 'scheduled', timer))?.launcher).toEqual(timer);
			expect((await provenanceSeenBy(target, 'manual'))?.launcher).toEqual(TEST_LAUNCHER);
		});
	}

	test('a catch-up sweep is aidd deciding, because nobody asked for it', async () => {
		// Work that came due while aidd was not running. It reaches the same launchers a Run now
		// does, and must not borrow the operator's name on the way.
		expect((await provenanceSeenBy({ type: 'director' }, 'catch_up'))?.initiator).toBe(
			'automatic',
		);
	});

	test('Run now is recorded as the person who pressed it', async () => {
		expect((await provenanceSeenBy({ type: 'director' }, 'manual'))?.initiator).toBe(
			'operator',
		);
	});
});
