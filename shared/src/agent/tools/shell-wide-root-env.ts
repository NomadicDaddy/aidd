import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { gitExecutable } from '../../lib/executables.ts';
import { buildToolSubprocessEnv } from '../../subprocess-env.ts';

/** Holds the `reference-transaction` hook that refuses ref updates outside the run's own repository. */
const WIDE_ROOT_HOOKS = fileURLToPath(new URL('./git-hooks', import.meta.url));

/**
 * The environment a bash call adds when its root is wider than its working directory (a no-project
 * scheduled run). The shell policy judges the command it is given; this reaches every git process
 * that command starts, however it starts it (#100849):
 * - `core.hooksPath`, given through GIT_CONFIG_COUNT so children inherit it, points at a hook that
 *   aborts any branch, tag or HEAD update outside the run's own repository (#65722). It cannot stop
 *   a child's `reset --hard` or `checkout` changing another checkout's files before the update is
 *   refused, nor index writes, nor a program that clears this environment or writes `.git` itself.
 * - GIT_OPTIONAL_LOCKS=0 keeps `status` and `diff` in other repositories from refreshing their index.
 * @returns Nothing for any other run.
 */
export function wideRootGitEnv(cwd: string, root: string | undefined): Record<string, string> {
	if (root === undefined || resolve(root) === resolve(cwd)) return {};
	return {
		AIDD_OWN_GIT_DIR: ownGitDir(cwd),
		GIT_CONFIG_COUNT: '1',
		GIT_CONFIG_KEY_0: 'core.hooksPath',
		GIT_CONFIG_VALUE_0: WIDE_ROOT_HOOKS,
		GIT_OPTIONAL_LOCKS: '0',
	};
}

/**
 * The run's own git directory, spelled as git spells it, so the hook can compare the two. Empty
 * when the working directory is not a repository, and then the hook refuses every ref update.
 */
function ownGitDir(cwd: string): string {
	const result = spawnSync(gitExecutable(), ['rev-parse', '--absolute-git-dir'], {
		cwd,
		encoding: 'utf8',
		env: buildToolSubprocessEnv(),
		windowsHide: true,
	});
	return result.status === 0 ? result.stdout.trim() : '';
}
