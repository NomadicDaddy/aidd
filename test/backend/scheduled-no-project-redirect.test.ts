import { mkdir, readdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

import { ShellCommandRunner } from '../../backend/src/services/pipeline/shellCommandRunner.ts';
import {
	scheduledNoProjectDirFor,
	scheduledNoProjectPath,
} from '../../backend/src/services/scheduled/noProjectDir.ts';
import { noProjectHarness, type NoProjectHarness } from './_helpers/no-project-harness.ts';
import { insertScheduledExecution } from './_helpers/scheduled-execution.ts';

// remediation-20261122-no-project-scheduled-task-refused-at-the-root (Roger #64624): the
// no-project directory is accepted only where the filesystem actually leads inside the data
// directory. A junction put at its path, leading elsewhere, is refused before any launch and before
// any shell step, by the shared real-path guard; the spelling alone would have passed.

const disposals: (() => Promise<void>)[] = [];

afterEach(async () => {
	for (const dispose of disposals.splice(0)) await dispose();
});

/**
 * The harness with the no-project path replaced by a junction to a directory outside the data
 * directory, and that outside directory.
 * @returns The harness and the junction's target.
 */
async function redirected(): Promise<{ elsewhere: string; h: NoProjectHarness }> {
	const h = await noProjectHarness();
	disposals.push(h.dispose);
	const elsewhere = join(h.temp, 'elsewhere');
	await mkdir(elsewhere, { recursive: true });
	await symlink(elsewhere, scheduledNoProjectPath(h.dataDir), 'junction');
	return { elsewhere, h };
}

describe('a redirected no-project directory', () => {
	test('is refused before a directive or a recipe launches, and nothing is written there', async () => {
		const { elsewhere, h } = await redirected();
		await h.recipeService.writeRecipe({
			id: 'noop',
			name: 'Noop',
			parameters: [],
			steps: [
				{ configJson: { command: 'true' }, id: 'noop_1', name: 'Noop', stepType: 'shell' },
			],
		});
		const targets = [
			{ executionIntent: 'review-only', prompt: 'Summarize.', type: 'directive' },
			{ applyChanges: false, recipeId: 'noop', type: 'recipe' },
		] as const;
		for (const target of targets) {
			const result = await h.dispatcher.dispatch({
				executionId: insertScheduledExecution(h.sqlite, 'none'),
				projectPaths: [],
				scope: 'none',
				target,
				trigger: 'manual',
			});
			expect(result.children).toEqual([]);
			expect(result.errors.join('\n')).toContain('through a link');
		}
		expect(await readdir(elsewhere)).toEqual([]);
	});

	test('is refused as a shell step working directory, which it is not when it is real', async () => {
		const { elsewhere, h } = await redirected();
		const executionId = insertScheduledExecution(h.sqlite, 'none');
		const shell = new ShellCommandRunner({
			activeShellProcesses: new Map(),
			getAllowedRoots: () => [h.fleet],
			noProjectDirFor: (id) => scheduledNoProjectDirFor(h.db, h.dataDir, id),
		});
		const run = (cwd: string) =>
			shell.run('printf x > shell.txt', cwd, 'pipe_redirect', {
				scheduledTaskExecutionId: executionId,
			});

		const refused = await run(scheduledNoProjectPath(h.dataDir));
		expect(refused).toEqual({
			errorMessage: 'Shell step cwd is outside allowed roots',
			ok: false,
		});
		expect(await readdir(elsewhere)).toEqual([]);

		// The control: once the path is a real directory again, the same step runs there.
		await h.dispose();
		disposals.length = 0;
		const real = await noProjectHarness();
		disposals.push(real.dispose);
		const realShell = new ShellCommandRunner({
			activeShellProcesses: new Map(),
			getAllowedRoots: () => [real.fleet],
			noProjectDirFor: (id) => scheduledNoProjectDirFor(real.db, real.dataDir, id),
		});
		const realExecution = insertScheduledExecution(real.sqlite, 'none');
		const ran = await realShell.run('printf x > shell.txt', real.own, 'pipe_real', {
			scheduledTaskExecutionId: realExecution,
		});
		expect(ran.ok).toBe(true);
	});
});
