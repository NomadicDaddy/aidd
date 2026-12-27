import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import type { AutoFixRunner } from '../../backend/src/services/pipeline/autoFixRunner.ts';
import type { HookRunner } from '../../backend/src/services/pipeline/hookRunner.ts';
import type { StepDispatcher } from '../../backend/src/services/pipeline/stepDispatcher.ts';
import type { StepDispatchResult } from '../../backend/src/services/pipeline/types.ts';
import type { RecipeStepDefinition } from '../../backend/src/types.ts';

import { executeStep } from '../../backend/src/services/pipeline/stepRunner.ts';
import { testTempDir } from '../_helpers/temp.ts';
import {
	boundaryHarness,
	gitProject,
	metadataContext,
	seedSession,
	sessionRows,
} from './_helpers/boundary-pipeline.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

type Hook = (phase: string) => Promise<void>;

// executeStep with injected hooks and dispatch over a real database and a real git project.
async function runStep(
	projectDir: string,
	step: RecipeStepDefinition,
	dispatch: () => Promise<StepDispatchResult>,
	hook: Hook = async () => {},
) {
	const h = boundaryHarness(projectDir);
	await seedSession(h.db, projectDir, 1);
	let dispatched = 0;
	const run = executeStep(
		{
			autoFix: { run: async () => true } as unknown as AutoFixRunner,
			catalog: { findSkill: async () => undefined },
			dispatcher: {
				dispatch: async () => {
					dispatched += 1;
					return dispatch();
				},
			} as unknown as StepDispatcher,
			hooks: {
				run: async (input: { phase: string }) => hook(input.phase),
			} as unknown as HookRunner,
			lifecycle: h.lifecycle,
			stopFlags: new Set<string>(),
		},
		step,
		metadataContext(projectDir),
		1,
	);
	return { dispatched: () => dispatched, h, run };
}

const STEP: RecipeStepDefinition = { configJson: {}, id: 's', name: 'Step', stepType: 'shell' };
const OK = async (): Promise<StepDispatchResult> => ({ ok: true });

describe('each hook of a metadata-only step is checked on its own', () => {
	test('the post-hook runs while the attempt row is still in flight, and is checked before it ends', async () => {
		const projectDir = await gitProject();
		let rowStatusDuringHook: string | undefined;
		const { h, run } = await runStep(
			projectDir,
			{ ...STEP, postHookJson: { command: 'x' } },
			OK,
			async () => {
				rowStatusDuringHook = (await sessionRows(h.db))[0]?.status;
				await Bun.write(join(projectDir, 'outside.txt'), 'x');
			},
		);
		try {
			const result = await run;
			expect(rowStatusDuringHook).toBe('running');
			expect(result).toMatchObject({ boundaryFailed: true, ok: false });
			const row = (await sessionRows(h.db))[0];
			expect(row?.status).toBe('failed');
			expect(row?.failureKind).toBe('write-boundary');
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test('the step row is marked as owing the check while a guarded hook runs, and cleared when it passes', async () => {
		const projectDir = await gitProject();
		let markDuringHook: null | string | undefined;
		const { h, run } = await runStep(
			projectDir,
			{ ...STEP, postHookJson: { command: 'x' } },
			OK,
			async () => {
				markDuringHook = (await sessionRows(h.db))[0]?.failureKind;
				await Bun.write(join(projectDir, '.aidd', 'hook.txt'), 'x');
			},
		);
		try {
			expect(await run).toMatchObject({ ok: true });
			expect(markDuringHook).toBe('boundary-pending');
			const row = (await sessionRows(h.db))[0];
			expect(row?.status).toBe('completed');
			expect(row?.failureKind).toBeNull();
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test('a passing pre-hook clears the mark before a managed dispatch, so a restart mid-run re-attaches', async () => {
		const projectDir = await gitProject();
		let markDuringDispatch: null | string | undefined = 'unread';
		const { h, run } = await runStep(
			projectDir,
			{ ...STEP, preHookJson: { command: 'x' }, stepType: 'aidd-cli' },
			async () => {
				markDuringDispatch = (await sessionRows(h.db))[0]?.failureKind;
				return { ok: true };
			},
			async () => Bun.write(join(projectDir, '.aidd', 'hook.txt'), 'x').then(() => {}),
		);
		try {
			expect(await run).toMatchObject({ ok: true });
			expect(markDuringDispatch).toBeNull();
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test('a known dispatch violation is on the row before the post-hook, and a passing post-hook keeps it', async () => {
		const projectDir = await gitProject();
		let duringHook: { errorMessage: null | string; failureKind: null | string } | undefined;
		const { h, run } = await runStep(
			projectDir,
			{ ...STEP, onFailure: 'continue', postHookJson: { command: 'x' } },
			async () => {
				await Bun.write(join(projectDir, 'from-dispatch.txt'), 'x');
				return { ok: true };
			},
			async () => {
				duringHook = (await sessionRows(h.db))[0];
				await Bun.write(join(projectDir, '.aidd', 'hook.txt'), 'x');
			},
		);
		try {
			expect(await run).toMatchObject({ boundaryFailed: true, ok: false });
			expect(duringHook?.failureKind).toBe('write-boundary');
			expect(duringHook?.errorMessage).toContain('from-dispatch.txt');
			expect((await sessionRows(h.db))[0]?.failureKind).toBe('write-boundary');
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	for (const [stepType, expected] of [
		['shell', 'boundary-pending'],
		['aidd-cli', null],
	] as const) {
		test(`a guarded ${stepType} dispatch is ${expected ? '' : 'not '}marked as owing its check while it runs`, async () => {
			const projectDir = await gitProject();
			const seen: { mark?: null | string } = {};
			const { h, run } = await runStep(projectDir, { ...STEP, stepType }, async () => {
				seen.mark = (await sessionRows(h.db))[0]?.failureKind ?? null;
				return { ok: true };
			});
			try {
				expect(await run).toMatchObject({ ok: true });
				expect(seen.mark).toEqual(expected);
				expect((await sessionRows(h.db))[0]?.failureKind).toBeNull();
			} finally {
				h.sqlite.close();
				await removeTempTree(projectDir);
			}
		});
	}

	test('a pre-hook that writes outside .aidd/ stops the step before its dispatch', async () => {
		const projectDir = await gitProject();
		const { dispatched, h, run } = await runStep(
			projectDir,
			{ ...STEP, onFailure: 'continue', preHookJson: { command: 'x' } },
			OK,
			async () => Bun.write(join(projectDir, 'outside.txt'), 'x').then(() => {}),
		);
		try {
			expect(await run).toMatchObject({ boundaryFailed: true, ok: false });
			expect(dispatched()).toBe(0);
			expect((await sessionRows(h.db))[0]?.errorMessage).toContain('Pre-hook:');
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test('a hook that throws is still checked: the violation is recorded, then the error is thrown', async () => {
		const projectDir = await gitProject();
		const { h, run } = await runStep(
			projectDir,
			{ ...STEP, postHookJson: { command: 'x' } },
			OK,
			async () => {
				await Bun.write(join(projectDir, 'outside.txt'), 'x');
				throw new Error('hook blew up');
			},
		);
		try {
			await expect(run).rejects.toThrow('hook blew up');
			await run.catch(() => {});
			const row = (await sessionRows(h.db))[0];
			expect(row?.failureKind).toBe('write-boundary');
			expect(row?.errorMessage).toContain('outside.txt');
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test('a pre-hook that writes only under .aidd/ passes, and the dispatch is blamed for its own write', async () => {
		const projectDir = await gitProject();
		const { h, run } = await runStep(
			projectDir,
			{ ...STEP, preHookJson: { command: 'x' } },
			async () => {
				await Bun.write(join(projectDir, 'from-dispatch.txt'), 'x');
				return { ok: true };
			},
			async () => Bun.write(join(projectDir, '.aidd', 'hook.txt'), 'x').then(() => {}),
		);
		try {
			expect(await run).toMatchObject({ boundaryFailed: true, ok: false });
			const message = (await sessionRows(h.db))[0]?.errorMessage ?? '';
			expect(message).toContain('from-dispatch.txt');
			expect(message).not.toContain('Pre-hook');
			expect(message).not.toContain('hook.txt');
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test('a dispatch that wrote outside .aidd/ and failed is not retried', async () => {
		const projectDir = await gitProject();
		const { dispatched, h, run } = await runStep(
			projectDir,
			{ ...STEP, retryCount: 2 },
			async () => {
				await Bun.write(join(projectDir, 'outside.txt'), 'x');
				return { errorMessage: 'exited 1', exitCode: 1, ok: false };
			},
		);
		try {
			expect(await run).toMatchObject({ boundaryFailed: true, ok: false });
			expect(dispatched()).toBe(1);
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test('a recipe-ref wrapper with no hooks takes no snapshot, so a non-git tree is not refused', async () => {
		const projectDir = await testTempDir('aidd-hookless-wrapper-');
		const { dispatched, h, run } = await runStep(
			projectDir,
			{ configJson: { recipeName: 'child' }, id: 'w', name: 'wrap', stepType: 'recipe-ref' },
			OK,
		);
		try {
			expect(await run).toMatchObject({ ok: true });
			expect(dispatched()).toBe(1);
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});
});
