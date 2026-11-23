import { gitExecutable } from 'aidd-shared/lib/executables';
import { buildProjectCommandEnv } from 'aidd-shared/subprocess-env';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { canonicalProjectPath } from '../../paths.ts';
import { samePath } from '../project/discovery.ts';

// The scheduler's no-project directory sits under web.dataDir, which is often inside a Git checkout
// (aidd's own data/). Without a repository of its own, Git resolved it to that checkout, so a
// scheduled run's status, attribution and commits reached aidd's working tree: on 2026-11-23 a log
// review ran `git commit` against aidd main and only a failing hook stopped it
// (remediation-20261123-no-project-runs-reach-aidds-own-repository). This makes and keeps the
// directory its own repository, and refuses a launch there whenever it is not.

const GIT_TIMEOUT_MS = 30_000;

/** The pattern that keeps .aidd out of Git here, as everywhere (docs/reference/artifacts.md). */
const AIDD_EXCLUDE = '/.aidd/';

interface GitResult {
	ok: boolean;
	stderr: string;
	stdout: string;
}

/**
 * Runs git in `cwd` with no inherited GIT_* variable, so a GIT_DIR or GIT_WORK_TREE in the panel's
 * environment can never point the ownership check, or the init, at another repository.
 * @param cwd The directory git runs in.
 * @param args The git arguments.
 * @returns Whether it exited 0, with its output.
 */
async function git(cwd: string, args: string[]): Promise<GitResult> {
	const env = Object.fromEntries(
		Object.entries(buildProjectCommandEnv()).filter(([key]) => !/^GIT_/iu.test(key)),
	);
	let child: ReturnType<typeof Bun.spawn>;
	try {
		child = Bun.spawn([gitExecutable(), ...args], {
			cwd,
			env,
			stderr: 'pipe',
			stdin: 'ignore',
			stdout: 'pipe',
			windowsHide: true,
		});
	} catch (err) {
		// Bun.spawn throws, rather than exiting non-zero, when git is not installed.
		return { ok: false, stderr: err instanceof Error ? err.message : String(err), stdout: '' };
	}
	const timer = setTimeout(() => child.kill(), GIT_TIMEOUT_MS);
	try {
		const [stdout, stderr, code] = await Promise.all([
			new Response(child.stdout as ReadableStream).text(),
			new Response(child.stderr as ReadableStream).text(),
			child.exited,
		]);
		return { ok: code === 0, stderr, stdout };
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Whether `dir` is its own repository: its working-tree top, its Git directory and its common Git
 * storage all resolve to `dir` and `dir/.git`. An empty prefix alone is not proof, since a linked
 * worktree or a .git file pointing elsewhere also has one.
 * @param dir The canonical no-project directory.
 * @returns True only when Git sees `dir` as a repository of its own.
 */
async function ownsRepository(dir: string): Promise<boolean> {
	const probe = await git(dir, [
		'rev-parse',
		'--show-toplevel',
		'--absolute-git-dir',
		'--git-common-dir',
	]);
	if (!probe.ok) return false;
	const [top, gitDir, commonDir] = probe.stdout.split(/\r?\n/u);
	if (!top || !gitDir || !commonDir) return false;
	const own = canonicalProjectPath(join(dir, '.git'));
	return (
		samePath(canonicalProjectPath(top), dir) &&
		samePath(canonicalProjectPath(gitDir), own) &&
		samePath(canonicalProjectPath(resolve(dir, commonDir)), own)
	);
}

/**
 * Keeps .aidd out of the repository through its own info/exclude, not a working-tree .gitignore a
 * run could see as new, edit or commit. Enforced on every call, for a repository made here or one
 * that already existed.
 * @param dir The canonical no-project directory, already its own repository.
 */
async function excludeAidd(dir: string): Promise<void> {
	const file = join(dir, '.git', 'info', 'exclude');
	const current = existsSync(file) ? await readFile(file, 'utf8') : '';
	if (current.split(/\r?\n/u).some((line) => line.trim() === AIDD_EXCLUDE)) return;
	await mkdir(join(dir, '.git', 'info'), { recursive: true });
	const separator = current === '' || current.endsWith('\n') ? '' : '\n';
	await writeFile(file, `${current}${separator}${AIDD_EXCLUDE}\n`);
}

/**
 * Makes `dir` its own Git repository when it holds none, then checks, on every call, that it is
 * one. A directory with its own .git that Git does not resolve to `dir` (a .git file pointing
 * elsewhere, a linked worktree, a broken folder) is refused rather than repaired, and so is any
 * failure to run or initialise git: no scheduled run may fall through to an enclosing checkout.
 * @param dir The canonical no-project directory.
 * @throws {Error} When the directory is not, and cannot be made, its own repository.
 */
export async function ensureOwnRepository(dir: string): Promise<void> {
	if (!(await ownsRepository(dir))) {
		if (existsSync(join(dir, '.git'))) {
			throw new Error(
				`${dir} has a .git that does not make it its own repository, so no run may start there.`,
			);
		}
		const init = await git(dir, ['init']);
		if (!init.ok || !(await ownsRepository(dir))) {
			throw new Error(
				`${dir} could not be made its own Git repository (${init.stderr.trim() || 'git init failed'}), so no run may start there.`,
			);
		}
	}
	await excludeAidd(dir);
}

/**
 * The same guard for the Director's working directory, <web data dir>/director. Its cycle's CLI
 * fallback launches an agent run there (cycleExecutor.ts), which sits in the same checkout as the
 * scheduler's directory; the direct cycle is a single model call that runs nothing. Only that exact
 * directory is touched, so no other path a launch names is ever initialised.
 * @param dataDir The resolved web data directory.
 * @param projectDir The Director run's working directory.
 * @throws {Error} When that directory is not, and cannot be made, its own Git repository.
 */
export async function ensureDirectorRepository(dataDir: string, projectDir: string): Promise<void> {
	const director = canonicalProjectPath(join(dataDir, 'director'));
	const dir = canonicalProjectPath(projectDir);
	if (!samePath(dir, director)) return;
	await mkdir(dir, { recursive: true });
	await ensureOwnRepository(dir);
}
