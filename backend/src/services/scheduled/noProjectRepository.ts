import { gitExecutable } from 'aidd-shared/lib/executables';
import { buildProjectCommandEnv } from 'aidd-shared/subprocess-env';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { assertAllowedPath, canonicalProjectPath, pathIsInside } from '../../paths.ts';
import { samePath } from '../project/discovery.ts';
import { physical, placeExclusion, refuse } from './noProjectExcludeFile.ts';

// The scheduler's no-project directory sits under web.dataDir, which is often inside a Git checkout
// (aidd's own data/). Without a repository of its own, Git resolved it to that checkout, so a
// scheduled run's status, attribution and commits reached aidd's working tree: on 2026-11-23 a log
// review ran `git commit` against aidd main and only a failing hook stopped it
// (remediation-20261123-no-project-runs-reach-aidds-own-repository). This makes and keeps the
// directory its own repository, and refuses a launch there whenever it is not.

const GIT_TIMEOUT_MS = 30_000;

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
 * Whether `dir` is its own repository where the filesystem leads: its working-tree top, its Git
 * directory and its common Git storage all resolve physically to `dir` and its own `.git`, which
 * itself lies inside `dir`. An empty prefix alone is not proof, since a linked worktree or a .git
 * file pointing elsewhere also has one, and neither is a spelling, since a junction keeps it.
 * @param dir The canonical no-project directory.
 * @returns True only when Git sees `dir` as a repository of its own.
 */
async function ownsRepository(dir: string): Promise<boolean> {
	const reported = await reportedPaths(dir);
	const realDir = physical(dir);
	const realGit = physical(join(dir, '.git'));
	if (reported === null || realDir === null || realGit === null) return false;
	if (!pathIsInside(realDir, realGit)) return false;
	return (
		physicallyAt(reported.top, realDir) &&
		physicallyAt(reported.gitDir, realGit) &&
		physicallyAt(reported.commonDir, realGit)
	);
}

/**
 * Where Git says `dir`'s working-tree top, Git directory and common storage are.
 * @param dir The directory Git runs in.
 * @returns The three paths, the common one made absolute, or null when Git cannot say.
 */
async function reportedPaths(
	dir: string,
): Promise<{ commonDir: string; gitDir: string; top: string } | null> {
	const probe = await git(dir, [
		'rev-parse',
		'--show-toplevel',
		'--absolute-git-dir',
		'--git-common-dir',
	]);
	const [top, gitDir, commonDir] = probe.ok ? probe.stdout.split(/\r?\n/u) : [];
	if (!top || !gitDir || !commonDir) return null;
	return { commonDir: resolve(dir, commonDir), gitDir, top };
}

/**
 * Whether `path` is physically `expected`, every link resolved.
 * @param path The path Git reported.
 * @param expected The physical path it must be.
 * @returns True when they are the same place.
 */
function physicallyAt(path: string, expected: string): boolean {
	const real = physical(path);
	return real !== null && samePath(real, expected);
}

/**
 * Keeps .aidd out of the repository through its own info/exclude, not a working-tree .gitignore a
 * run could see as new, edit or commit, then checks that Git actually ignores it there. Enforced on
 * every call, for a repository made here or one that already existed. The exclude file is written
 * only where it physically lies inside the repository's own .git, and a repository that already
 * tracks a .aidd path is refused, its index untouched (docs/reference/artifacts.md).
 * @param dir The canonical no-project directory, already its own repository.
 * @throws {Error} When the exclusion cannot be placed, does not take effect, or .aidd is tracked.
 */
async function excludeAidd(dir: string): Promise<void> {
	await placeExclusion(dir);
	// Tracked paths first: Git applies no ignore rule to a tracked file, so check-ignore would only
	// report the directory as not ignored, and this says why.
	const tracked = await git(dir, ['ls-files', '--', '.aidd']);
	if (!tracked.ok || tracked.stdout.trim() !== '') refuse(dir, 'tracks .aidd paths in Git');
	// The whole directory, not one file in it: a rule set can ignore a probe path while another
	// metadata path stays visible. Git never looks inside an ignored directory.
	if (!(await git(dir, ['check-ignore', '-q', '.aidd/'])).ok) {
		refuse(dir, 'does not ignore .aidd in Git');
	}
	if (await aiddVisible(dir)) refuse(dir, 'shows .aidd paths to Git');
}

/**
 * Whether Git still lists anything under an existing .aidd, as a belt to check-ignore's braces.
 * @param dir The no-project directory.
 * @returns True when .aidd exists and Git status names a path in it, or cannot say.
 */
async function aiddVisible(dir: string): Promise<boolean> {
	if (!existsSync(join(dir, '.aidd'))) return false;
	const status = await git(dir, [
		'status',
		'--porcelain',
		'--untracked-files=all',
		'--',
		'.aidd',
	]);
	return !status.ok || status.stdout.trim() !== '';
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
	if (!samePath(canonicalProjectPath(projectDir), director)) return;
	// The scheduler's directory's real-path containment, applied here too, and before the directory
	// is made: a link at this path leading out of the data directory, dangling or not, is refused
	// without its target being created. Checked again once it exists, before any Git work.
	assertAllowedPath([dataDir], director);
	await mkdir(director, { recursive: true });
	await ensureOwnRepository(canonicalProjectPath(assertAllowedPath([dataDir], director)));
}
