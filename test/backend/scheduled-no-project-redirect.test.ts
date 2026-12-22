import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

import { ShellCommandRunner } from '../../backend/src/services/pipeline/shellCommandRunner.ts';
import {
	scheduledNoProjectDirFor,
	scheduledNoProjectPath,
} from '../../backend/src/services/scheduled/noProjectDir.ts';
import { noProjectHarness, type NoProjectHarness } from './_helpers/no-project-harness.ts';
import { insertScheduledExecution } from './_helpers/scheduled-execution.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// scheduled-tasks, final block #21–22 (Roger #64624): the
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
				launcher: TEST_LAUNCHER,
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

	// Roger #65807 5Q-1: containment is checked before the directory is made, so a junction whose
	// target does not exist is refused before mkdir runs. On Windows the old order passed this too,
	// since a recursive mkdir over an existing dangling junction did not create its target (#65858);
	// the test pins the refusal and the untouched target, whatever mkdir does.
	test('a dangling junction is refused before anything is made at its target', async () => {
		const h = await noProjectHarness();
		disposals.push(h.dispose);
		const missing = join(h.temp, 'not-made');
		await symlink(missing, scheduledNoProjectPath(h.dataDir), 'junction');
		const result = await h.dispatcher.dispatch({
			executionId: insertScheduledExecution(h.sqlite, 'none'),
			launcher: TEST_LAUNCHER,
			projectPaths: [],
			scope: 'none',
			target: { executionIntent: 'review-only', prompt: 'Summarize.', type: 'directive' },
			trigger: 'manual',
		});
		expect(result.children).toEqual([]);
		expect(result.errors.join('\n')).toContain('through a link');
		expect(existsSync(missing)).toBe(false);
	});

	// The same step in a session with no project, run in the no-project directory.
	function runShellStep(h: NoProjectHarness, roots: string[]) {
		const shell = new ShellCommandRunner({
			activeShellProcesses: new Map(),
			getAllowedRoots: () => roots,
			noProjectDirFor: (id) => scheduledNoProjectDirFor(h.db, h.dataDir, id),
		});
		return shell.run('printf x > shell.txt', scheduledNoProjectPath(h.dataDir), 'pipe_shell', {
			scheduledTaskExecutionId: insertScheduledExecution(h.sqlite, 'none'),
		});
	}

	// Roots that leave the data directory out, and an ordinary root that contains it by spelling,
	// where the roots check alone would have passed the redirected directory (Roger #64663).
	const rootCases = [
		{
			name: 'roots that leave the data directory out',
			roots: (h: NoProjectHarness) => [h.fleet],
		},
		{
			name: 'a root that contains the data directory',
			roots: (h: NoProjectHarness) => [h.temp],
		},
	];

	for (const { name, roots } of rootCases) {
		test(`is refused as a shell step working directory under ${name}`, async () => {
			const { elsewhere, h } = await redirected();
			expect(await runShellStep(h, roots(h))).toEqual({
				errorMessage: 'Shell step cwd is outside allowed roots',
				ok: false,
			});
			expect(await readdir(elsewhere)).toEqual([]);
		});

		test(`runs a shell step there when it is a real directory, under ${name}`, async () => {
			const h = await noProjectHarness();
			disposals.push(h.dispose);
			// The session's launch creates the directory before any step runs.
			await mkdir(h.own, { recursive: true });
			expect((await runShellStep(h, roots(h))).ok).toBe(true);
		});
	}

	// Windows accepts any letter case for a directory and reports a process's cwd as it was given,
	// so a step whose cwd names the no-project directory in other letters shows which string the
	// shell was spawned with: the guard's own, never the step's (Roger #64683).
	test.if(process.platform === 'win32')(
		'spawns the shell step in the directory the guard returned, not the step spelling',
		async () => {
			const h = await noProjectHarness();
			disposals.push(h.dispose);
			await mkdir(h.own, { recursive: true });
			const shell = new ShellCommandRunner({
				activeShellProcesses: new Map(),
				getAllowedRoots: () => [h.fleet],
				noProjectDirFor: (id) => scheduledNoProjectDirFor(h.db, h.dataDir, id),
			});
			const respelled = h.own.toUpperCase();
			expect(respelled).not.toBe(h.own);
			const result = await shell.run('pwd -W > spawned-cwd.txt', respelled, 'pipe_cwd', {
				scheduledTaskExecutionId: insertScheduledExecution(h.sqlite, 'none'),
			});
			expect(result.ok).toBe(true);
			const spawned = (await readFile(join(h.own, 'spawned-cwd.txt'), 'utf8')).trim();
			const expected = h.own.replaceAll('\\', '/');
			// pwd -W always capitalises the drive letter; everything after it is the spawned string.
			expect(spawned.slice(0, 1).toLowerCase()).toBe(expected.slice(0, 1).toLowerCase());
			expect(spawned.slice(1)).toBe(expected.slice(1));
		},
	);
});
