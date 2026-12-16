import { describe, expect, test } from 'bun:test';

import type { RecipeDefinition } from '../../backend/src/types.ts';

import {
	boundaryHarness,
	gitProject,
	managed,
	metadataContext,
	seedSession,
	sessionRows,
	WRITES_OUTSIDE,
} from './_helpers/boundary-pipeline.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

function recipe(id: string, steps: RecipeDefinition['steps']): RecipeDefinition {
	return { id, name: id, parameters: [], steps } as unknown as RecipeDefinition;
}

// audit-git-destructive-safety-1793521887: a metadata-only step's post-hook ran after the step's
// boundary check, and a recipe-ref wrapper's hooks were never checked. A failed step alone did not
// stop a recipe either: onFailure: continue was applied again at each level. These drive the real
// executor, real shell hooks and a real database, and count the managed runs launched.
describe('a write-boundary failure stops the recipe', () => {
	test('a post-hook that writes outside .aidd/ fails its step, and continue does not reach the next', async () => {
		const projectDir = await gitProject();
		const h = boundaryHarness(projectDir);
		try {
			await seedSession(h.db, projectDir, 2);
			const result = await h.executor.executeRecipeSteps(
				recipe('recipe', [
					managed('one', { onFailure: 'continue', postHookJson: WRITES_OUTSIDE }),
					managed('two'),
				]),
				metadataContext(projectDir),
			);
			expect(result).toMatchObject({ boundaryFailed: true, ok: false, stopped: false });
			expect(h.launched).toEqual(['one']);
			const step = (await sessionRows(h.db)).find((row) => row.stepName === 'one');
			expect(step?.status).toBe('failed');
			expect(step?.failureKind).toBe('write-boundary');
			expect(step?.errorMessage).toContain(
				'Post-hook: Metadata-only session wrote outside .aidd/',
			);
			expect(step?.errorMessage).toContain('outside.txt');
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test('the same violation inside a nested recipe stops the parent recipe too', async () => {
		const projectDir = await gitProject();
		const child = recipe('child', [
			managed('inner', { onFailure: 'continue', postHookJson: WRITES_OUTSIDE }),
			managed('inner-two'),
		]);
		const h = boundaryHarness(projectDir, { child });
		try {
			await seedSession(h.db, projectDir, 2);
			const result = await h.executor.executeRecipeSteps(
				recipe('recipe', [
					{
						configJson: { recipeName: 'child' },
						id: 'wrap',
						name: 'wrap',
						onFailure: 'continue',
						stepType: 'recipe-ref',
					},
					managed('after'),
				]),
				metadataContext(projectDir),
			);
			expect(result).toMatchObject({ boundaryFailed: true, ok: false });
			expect(h.launched).toEqual(['inner']);
			const wrapper = (await sessionRows(h.db)).find((row) => row.stepName === 'wrap');
			expect(wrapper?.failureKind).toBe('write-boundary');
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test('a nested hook that crosses the boundary and then throws still stops the wrapper, with no retry', async () => {
		const projectDir = await gitProject();
		const child = recipe('child', [
			managed('inner', { postHookJson: WRITES_OUTSIDE }),
			managed('inner-two'),
		]);
		const h = boundaryHarness(projectDir, { child });
		// The hook's own row write fails after its command has written outside.txt, so HookRunner
		// throws after the violation, as any hook failure past its command would.
		const hookRows = new Set<string>();
		const create = h.lifecycle.createStepResult.bind(h.lifecycle);
		const complete = h.lifecycle.completeStep.bind(h.lifecycle);
		h.lifecycle.createStepResult = async (input) => {
			const row = await create(input);
			if (input.stepType === 'hook') hookRows.add(row.id);
			return row;
		};
		h.lifecycle.completeStep = async (input) => {
			if (hookRows.has(input.resultId)) throw new Error('hook row write failed');
			return complete(input);
		};
		try {
			await seedSession(h.db, projectDir, 2);
			const result = await h.executor.executeRecipeSteps(
				recipe('recipe', [
					{
						configJson: { recipeName: 'child' },
						id: 'wrap',
						name: 'wrap',
						onFailure: 'continue',
						retryCount: 2,
						stepType: 'recipe-ref',
					},
					managed('after'),
				]),
				metadataContext(projectDir),
			);
			expect(result).toMatchObject({ boundaryFailed: true, ok: false });
			expect(h.launched).toEqual(['inner']);
			const rows = await sessionRows(h.db);
			expect(rows.filter((row) => row.stepName === 'wrap')).toHaveLength(1);
			const wrapper = rows.find((row) => row.stepName === 'wrap');
			expect(wrapper?.failureKind).toBe('write-boundary');
			expect(wrapper?.errorMessage).toContain('outside.txt');
			expect(wrapper?.errorMessage).toContain('the hook then threw: hook row write failed');
			expect(rows.find((row) => row.stepName === 'inner')?.failureKind).toBe(
				'write-boundary',
			);
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test("a recipe-ref wrapper's own pre-hook is checked, and its child recipe never starts", async () => {
		const projectDir = await gitProject();
		const h = boundaryHarness(projectDir, { child: recipe('child', [managed('inner')]) });
		try {
			await seedSession(h.db, projectDir, 2);
			const result = await h.executor.executeRecipeSteps(
				recipe('recipe', [
					{
						configJson: { recipeName: 'child' },
						id: 'wrap',
						name: 'wrap',
						onFailure: 'continue',
						preHookJson: WRITES_OUTSIDE,
						stepType: 'recipe-ref',
					},
					managed('after'),
				]),
				metadataContext(projectDir),
			);
			expect(result).toMatchObject({ boundaryFailed: true, ok: false });
			expect(h.launched).toEqual([]);
			const wrapper = (await sessionRows(h.db)).find((row) => row.stepName === 'wrap');
			expect(wrapper?.errorMessage).toContain('Pre-hook:');
			expect(wrapper?.errorMessage).toContain('outside.txt');
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test("a recipe-ref wrapper's own post-hook is checked after its child recipe", async () => {
		const projectDir = await gitProject();
		const h = boundaryHarness(projectDir, { child: recipe('child', [managed('inner')]) });
		try {
			await seedSession(h.db, projectDir, 2);
			const result = await h.executor.executeRecipeSteps(
				recipe('recipe', [
					{
						configJson: { recipeName: 'child' },
						id: 'wrap',
						name: 'wrap',
						onFailure: 'continue',
						postHookJson: WRITES_OUTSIDE,
						stepType: 'recipe-ref',
					},
					managed('after'),
				]),
				metadataContext(projectDir),
			);
			expect(result).toMatchObject({ boundaryFailed: true, ok: false });
			expect(h.launched).toEqual(['inner']);
			const wrapper = (await sessionRows(h.db)).find((row) => row.stepName === 'wrap');
			expect(wrapper?.errorMessage).toContain('Post-hook:');
			expect(wrapper?.failureKind).toBe('write-boundary');
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test('a stop that lands after a managed run exited 76 keeps the boundary kind on the row', async () => {
		const projectDir = await gitProject();
		const h = boundaryHarness(projectDir, {}, { one: 76 });
		const context = metadataContext(projectDir);
		const setRunId = h.lifecycle.setStepRunId.bind(h.lifecycle);
		// The operator's stop arrives while the run is in flight; the tree itself stays clean.
		h.lifecycle.setStepRunId = async (resultId, runId) => {
			h.stopFlags.add(context.sessionId);
			return setRunId(resultId, runId);
		};
		try {
			await seedSession(h.db, projectDir, 2);
			await h.executor.executeRecipeSteps(
				recipe('recipe', [managed('one'), managed('two')]),
				context,
			);
			expect(h.launched).toEqual(['one']);
			const step = (await sessionRows(h.db)).find((row) => row.stepName === 'one');
			expect(step?.failureKind).toBe('write-boundary');
			expect(step?.exitCode).toBe(76);
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test('a managed run whose own CLI exited 76 is not retried, and continue does not pass it', async () => {
		const projectDir = await gitProject();
		const h = boundaryHarness(projectDir, {}, { one: 76 });
		try {
			await seedSession(h.db, projectDir, 2);
			const result = await h.executor.executeRecipeSteps(
				recipe('recipe', [
					managed('one', { onFailure: 'continue', retryCount: 2 }),
					managed('two'),
				]),
				metadataContext(projectDir),
			);
			expect(result).toMatchObject({ boundaryFailed: true, ok: false });
			expect(h.launched).toEqual(['one']);
			const step = (await sessionRows(h.db)).find((row) => row.stepName === 'one');
			expect(step?.failureKind).toBe('write-boundary');
			expect(step?.exitCode).toBe(76);
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test('a shell step that exits 76 keeps its ordinary failure policy', async () => {
		const projectDir = await gitProject();
		const h = boundaryHarness(projectDir);
		try {
			await seedSession(h.db, projectDir, 2);
			const result = await h.executor.executeRecipeSteps(
				recipe('recipe', [
					{
						configJson: { command: 'exit 76' },
						id: 'shell',
						name: 'shell',
						onFailure: 'continue',
						stepType: 'shell',
					},
					managed('two'),
				]),
				metadataContext(projectDir),
			);
			expect(result).toMatchObject({ ok: true });
			expect(h.launched).toEqual(['two']);
			const step = (await sessionRows(h.db)).find((row) => row.stepName === 'shell');
			expect(step?.status).toBe('failed');
			expect(step?.exitCode).toBe(76);
			expect(step?.failureKind).toBeNull();
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});
});
