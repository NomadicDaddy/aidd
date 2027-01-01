import { existsSync } from 'node:fs';
import { link, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

import { isProcessAlive } from '../../shared/src/lib/processTree.ts';

import { canonicalProjectPath } from '../../backend/src/paths.ts';
import { scheduledNoProjectPath } from '../../backend/src/services/scheduled/noProjectDir.ts';
import {
	ensureDirectorRepository,
	ensureOwnRepository,
} from '../../backend/src/services/scheduled/noProjectRepository.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { noProjectHarness, settled } from './_helpers/no-project-harness.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { insertScheduledExecution } from './_helpers/scheduled-execution.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// scheduled-tasks, final block #21–25: the scheduler's no-project
// directory sits under web.dataDir, often inside a Git checkout (aidd's own data/). It must be its
// own repository, checked on every call, so a scheduled run's Git work never reaches the checkout
// around it; and .aidd stays out of Git there too.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** Runs git with no inherited GIT_* variable and a test identity, returning trimmed stdout. */
function git(cwd: string, ...args: string[]): string {
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)),
	);
	const result = Bun.spawnSync(['git', '-c', 'user.email=t@test', '-c', 'user.name=t', ...args], {
		cwd,
		env,
		windowsHide: true,
	});
	if (result.exitCode !== 0)
		throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`);
	return result.stdout.toString().trim();
}

/** A checkout with one commit, standing in for aidd's own, and the no-project path inside it. */
async function enclosing(): Promise<{ checkout: string; dir: string; head: string }> {
	const temp = await testTempDir('aidd-no-project-repo-');
	cleanups.push(() => removeTempTree(temp));
	const checkout = join(temp, 'checkout');
	await mkdir(checkout, { recursive: true });
	git(checkout, 'init', '-q');
	await writeFile(join(checkout, 'tracked.txt'), 'tracked\n');
	git(checkout, 'add', 'tracked.txt');
	git(checkout, 'commit', '-q', '-m', 'base');
	const dir = scheduledNoProjectPath(join(checkout, 'data'));
	await mkdir(dir, { recursive: true });
	return { checkout, dir: canonicalProjectPath(dir), head: git(checkout, 'rev-parse', 'HEAD') };
}

describe('the no-project directory is its own Git repository', () => {
	test('inside a checkout, it becomes its own repository and the checkout is untouched', async () => {
		const { checkout, dir, head } = await enclosing();
		// The bug being fixed: before, Git resolves the directory to the checkout around it.
		expect(git(dir, 'rev-parse', '--show-toplevel')).toBe(
			git(checkout, 'rev-parse', '--show-toplevel'),
		);
		await ensureOwnRepository(dir);
		expect(canonicalProjectPath(git(dir, 'rev-parse', '--show-toplevel'))).toBe(dir);
		expect(await readFile(join(dir, '.git', 'info', 'exclude'), 'utf8')).toContain('/.aidd/');
		expect(git(checkout, 'rev-parse', 'HEAD')).toBe(head);
		expect(git(checkout, 'diff', '--cached', '--name-only')).toBe('');
	});

	test('a repeat call keeps the same repository and adds the exclusion once', async () => {
		const { dir } = await enclosing();
		await ensureOwnRepository(dir);
		await writeFile(join(dir, 'fixture.txt'), 'fixture\n');
		git(dir, 'add', 'fixture.txt');
		git(dir, 'commit', '-q', '-m', 'fixture');
		const head = git(dir, 'rev-parse', 'HEAD');
		await ensureOwnRepository(dir);
		expect(git(dir, 'rev-parse', 'HEAD')).toBe(head);
		const exclude = await readFile(join(dir, '.git', 'info', 'exclude'), 'utf8');
		expect(exclude.split('\n').filter((line) => line.trim() === '/.aidd/')).toHaveLength(1);
	});

	test('its .aidd records stay out of Git: no status residue, and they cannot be added', async () => {
		const { dir } = await enclosing();
		await ensureOwnRepository(dir);
		await mkdir(join(dir, '.aidd', 'iterations'), { recursive: true });
		await writeFile(join(dir, '.aidd', 'iterations', '003.json'), '{}\n');
		await writeFile(join(dir, '.aidd', 'CHANGELOG.md'), '# log\n');
		expect(git(dir, 'status', '--porcelain', '--untracked-files=all')).toBe('');
		expect(() => git(dir, 'add', '.aidd/CHANGELOG.md')).toThrow();
	});

	test('a .git that points elsewhere, a broken .git and a linked worktree are refused', async () => {
		const { checkout, dir } = await enclosing();
		await writeFile(join(dir, '.git'), `gitdir: ${join(checkout, '.git')}\n`);
		await expect(ensureOwnRepository(dir)).rejects.toThrow('not make it its own repository');
		const broken = canonicalProjectPath(join(checkout, 'data', 'broken'));
		await mkdir(join(broken, '.git'), { recursive: true });
		await expect(ensureOwnRepository(broken)).rejects.toThrow('not make it its own repository');
		const linked = join(checkout, 'data', 'linked');
		git(checkout, 'worktree', 'add', '-q', linked);
		await expect(ensureOwnRepository(canonicalProjectPath(linked))).rejects.toThrow(
			'not make it its own repository',
		);
	});

	test('without git, the directory is refused rather than left in the checkout', async () => {
		const { dir } = await enclosing();
		const emptyPath = await testTempDir('aidd-no-git-path-');
		cleanups.push(() => removeTempTree(emptyPath));
		const saved = process.env.PATH;
		process.env.PATH = emptyPath;
		try {
			await expect(ensureOwnRepository(dir)).rejects.toThrow(
				'could not be made its own Git repository',
			);
		} finally {
			process.env.PATH = saved;
		}
	});

	test("the Director's data/director gets the same guard, and no other path is touched", async () => {
		const { checkout, head } = await enclosing();
		const dataDir = join(checkout, 'data');
		const director = canonicalProjectPath(join(dataDir, 'director'));
		await ensureDirectorRepository(dataDir, director);
		expect(canonicalProjectPath(git(director, 'rev-parse', '--show-toplevel'))).toBe(director);
		expect(git(checkout, 'rev-parse', 'HEAD')).toBe(head);
		const other = join(checkout, 'elsewhere');
		await mkdir(other, { recursive: true });
		await ensureDirectorRepository(dataDir, other);
		expect(canonicalProjectPath(git(other, 'rev-parse', '--show-toplevel'))).toBe(
			canonicalProjectPath(checkout),
		);
	});

	test('a .git junction to another repository and a redirected director are refused', async () => {
		const { checkout, dir } = await enclosing();
		const other = join(checkout, '..', 'other');
		await mkdir(other, { recursive: true });
		git(other, 'init', '-q');
		await symlink(join(other, '.git'), join(dir, '.git'), 'junction');
		await expect(ensureOwnRepository(dir)).rejects.toThrow('not make it its own repository');
		const dataDir = join(checkout, 'data-redirected');
		const elsewhere = join(checkout, '..', 'elsewhere');
		await mkdir(dataDir, { recursive: true });
		await mkdir(elsewhere, { recursive: true });
		await symlink(elsewhere, join(dataDir, 'director'), 'junction');
		await expect(ensureDirectorRepository(dataDir, join(dataDir, 'director'))).rejects.toThrow(
			'through a link',
		);
		expect(existsSync(join(elsewhere, '.git'))).toBe(false);
	});

	test('a reused repository that un-ignores .aidd, or tracks it, is refused, index untouched', async () => {
		const { dir } = await enclosing();
		await ensureOwnRepository(dir);
		await writeFile(join(dir, '.gitignore'), '!/.aidd/\n');
		await expect(ensureOwnRepository(dir)).rejects.toThrow('does not ignore .aidd');
		await writeFile(join(dir, '.gitignore'), '');
		await mkdir(join(dir, '.aidd'), { recursive: true });
		await writeFile(join(dir, '.aidd', 'tracked.md'), 'tracked\n');
		git(dir, 'add', '-f', '.aidd/tracked.md');
		await expect(ensureOwnRepository(dir)).rejects.toThrow('tracks .aidd paths');
		expect(git(dir, 'ls-files', '--', '.aidd')).toBe('.aidd/tracked.md');
	});

	test('a partial exclusion that ignores only some .aidd paths is refused', async () => {
		const { dir } = await enclosing();
		await ensureOwnRepository(dir);
		// The directory un-ignored, one probe-shaped path ignored: a single-file check would pass.
		await writeFile(join(dir, '.gitignore'), '!/.aidd/\n/.aidd/probe\n');
		await expect(ensureOwnRepository(dir)).rejects.toThrow('does not ignore .aidd');
	});

	test('an exclude file that is a link to a file elsewhere is refused, the outside file untouched', async () => {
		const { checkout, dir } = await enclosing();
		await ensureOwnRepository(dir);
		const exclude = join(dir, '.git', 'info', 'exclude');
		const outside = join(checkout, '..', 'outside-exclude');
		await writeFile(outside, 'outside\n');
		await rm(exclude);
		await link(outside, exclude);
		await expect(ensureOwnRepository(dir)).rejects.toThrow('exclude file that is not its own');
		expect(await readFile(outside, 'utf8')).toBe('outside\n');
		await rm(exclude);
		// A symbolic link too, where this machine lets the test make one.
		const made = await symlink(outside, exclude, 'file').then(
			() => true,
			() => false,
		);
		if (made) {
			await expect(ensureOwnRepository(dir)).rejects.toThrow(
				'exclude file that is not its own',
			);
			expect(await readFile(outside, 'utf8')).toBe('outside\n');
		}
	});
});

// A fake CLI that commits a regular fixture file in the directory it was given.
const COMMITTING_CLI = `
const __dir = process.argv[process.argv.indexOf('--project-dir') + 1];
if (__dir) {
	const { writeFile } = await import('node:fs/promises');
	const { join } = await import('node:path');
	await writeFile(join(__dir, 'fixture.txt'), 'fixture');
	const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
	const run = (args) => Bun.spawnSync(['git', '-c', 'user.email=t@test', '-c', 'user.name=t', ...args], { cwd: __dir, env, windowsHide: true });
	run(['add', 'fixture.txt']);
	run(['commit', '-q', '-m', 'scheduled fixture']);
}
`;

// A fake CLI that writes only its own .aidd records, as a metadata-only run does.
const METADATA_CLI = `
const __dir = process.argv[process.argv.indexOf('--project-dir') + 1];
if (__dir) {
	const { mkdir, writeFile } = await import('node:fs/promises');
	const { join } = await import('node:path');
	await mkdir(join(__dir, '.aidd', 'iterations'), { recursive: true });
	await writeFile(join(__dir, '.aidd', 'iterations', '001.json'), '{}');
	await writeFile(join(__dir, '.aidd', 'CHANGELOG.md'), '# scheduled run');
}
`;

/**
 * Makes the harness's temp folder a checkout with one commit, so the data directory sits inside
 * it, then dispatches one no-project directive and waits for its run to finish.
 * @param cli What the fake CLI does.
 * @returns The harness, the checkout's state before the run, and the finished run.
 */
async function runInsideCheckout(cli: string) {
	const h = await noProjectHarness(cli);
	cleanups.push(h.dispose);
	git(h.temp, 'init', '-q');
	await writeFile(join(h.temp, 'tracked.txt'), 'tracked\n');
	git(h.temp, 'add', 'tracked.txt');
	git(h.temp, 'commit', '-q', '-m', 'base');
	const before = {
		head: git(h.temp, 'rev-parse', 'HEAD'),
		status: git(h.temp, 'status', '--porcelain'),
	};
	const result = await h.dispatcher.dispatch({
		executionId: insertScheduledExecution(h.sqlite, 'none'),
		launcher: TEST_LAUNCHER,
		projectPaths: [],
		scope: 'none',
		target: { executionIntent: 'apply-changes', prompt: 'Work here.', type: 'directive' },
		trigger: 'manual',
	});
	expect(result.errors).toEqual([]);
	const run = await settled(
		() => h.runService.getRun(result.children[0]?.id ?? ''),
		(row) => row.status !== 'queued' && row.status !== 'running',
	);
	expect(run.projectPath).toBe(h.own);
	// The checkout around the run: same HEAD, empty index, same working-tree status.
	expect(git(h.temp, 'rev-parse', 'HEAD')).toBe(before.head);
	expect(git(h.temp, 'diff', '--cached', '--name-only')).toBe('');
	expect(git(h.temp, 'status', '--porcelain')).toBe(before.status);
	expect(git(h.temp, 'log', '--format=%s')).toBe('base');
	return { h, run };
}

describe('a scheduled run with no project, with the data directory inside a checkout', () => {
	test('commits only in its own repository; the checkout around it is unchanged', async () => {
		const { h } = await runInsideCheckout(COMMITTING_CLI);
		expect(git(h.own, 'log', '-1', '--format=%s')).toBe('scheduled fixture');
	});

	test('a metadata-only run completes with no residue and no .aidd path committed', async () => {
		const { h, run } = await runInsideCheckout(METADATA_CLI);
		expect(run.status).toBe('completed');
		// The stub really wrote its records, so the clean status below means they were ignored.
		expect(existsSync(join(h.own, '.aidd', 'iterations', '001.json'))).toBe(true);
		expect(existsSync(join(h.own, '.aidd', 'CHANGELOG.md'))).toBe(true);
		expect(git(h.own, 'status', '--porcelain', '--untracked-files=all')).toBe('');
		expect(git(h.own, 'ls-files', '--', '.aidd')).toBe('');
	});

	// Roger #66187: on Windows a detached run's row keeps pid null, so the harness must learn the
	// run's processes from the fake CLI itself, and dispose must outwait them before removing the tree.
	test('the harness records the run processes and outwaits them on dispose', async () => {
		const { h } = await runInsideCheckout(METADATA_CLI);
		const pids = await h.runPids();
		expect(pids.length).toBeGreaterThan(0);
		await h.dispose();
		// Windows can hold the tree a little longer; dispose then leaves and logs it (#69697), and
		// no-project-harness-cleanup.test.ts covers the removal. So only the processes count here.
		expect(pids.filter((pid) => isProcessAlive(pid))).toEqual([]);
	});
});
