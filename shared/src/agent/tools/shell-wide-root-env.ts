import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { boundedGitProbe } from '../../run-provenance-resolve.ts';
import { checkBashWorkspacePolicy } from './shell-policy.ts';

/** How long each git probe behind the guard may take before the bash call is refused. */
export const WIDE_ROOT_PROBE_TIMEOUT_MS = 10_000;

/** The name the guard is registered under, which `git hook list` reports back. */
const GUARD_NAME = 'aiddguard';

/** The hook that refuses ref updates outside the run's own repository, as sh sees its path. */
const GUARD_SCRIPT = fileURLToPath(
	new URL('./git-hooks/refuse-foreign-ref-updates.sh', import.meta.url),
).replaceAll('\\', '/');

/** The config that registers the guard beside any hooks a repository already has. */
const GUARD_CONFIG: readonly (readonly [string, string])[] = [
	[`hook.${GUARD_NAME}.event`, 'reference-transaction'],
	[`hook.${GUARD_NAME}.command`, `'${GUARD_SCRIPT}'`],
];

export const WIDE_ROOT_GUARD_UNAVAILABLE =
	"ERROR: this run's git guard could not be set up: git did not confirm the run's own repository or the guard's hook in time, so the command was not run";

/**
 * The environment a bash call adds when its root is wider than its working directory (a no-project
 * scheduled run). The shell policy judges the command it is given; this reaches every git process
 * that command starts, however it starts it (#100849):
 * - A config-defined reference-transaction hook, given through GIT_CONFIG_COUNT so children inherit
 *   it, aborts any branch, tag or HEAD update outside the run's own repository (#65722). It runs
 *   beside the repository's own hooks, so their checks still apply (#100903, #100904).
 * - GIT_OPTIONAL_LOCKS=0 keeps `status` and `diff` in other repositories from refreshing their index.
 *
 * It guards against accidental updates by git that honours the inherited configuration. It does not
 * stop a child's `reset --hard` or `checkout` changing another checkout's files before the update is
 * refused, index writes, a child that drops this environment or overrides it with its own
 * `-c hook.aiddguard.command=…`, or a program that writes `.git` without git.
 * @returns Nothing for any other run; for a wide-root run, the environment, or an error when git
 * cannot confirm the run's own repository and the guard within the deadline (the call is refused).
 */
export async function wideRootGitEnv(
	cwd: string,
	root: string | undefined,
	timeoutMs = WIDE_ROOT_PROBE_TIMEOUT_MS,
): Promise<{ env: Record<string, string> } | { error: string }> {
	if (root === undefined || resolve(root) === resolve(cwd)) return { env: {} };
	const own = await boundedGitProbe(['rev-parse', '--absolute-git-dir'], cwd, timeoutMs);
	const ownGitDir = own.stdout.trim();
	if (own.exitCode !== 0 || ownGitDir === '') return { error: WIDE_ROOT_GUARD_UNAVAILABLE };
	if (!(await guardListed(cwd, timeoutMs))) return { error: WIDE_ROOT_GUARD_UNAVAILABLE };
	return { env: guardEnv(ownGitDir) };
}

/** Whether this git runs config-defined hooks and lists the guard among reference-transaction's. */
async function guardListed(cwd: string, timeoutMs: number): Promise<boolean> {
	const listed = await boundedGitProbe(
		[
			...GUARD_CONFIG.flatMap(([key, value]) => ['-c', `${key}=${value}`]),
			'hook',
			'list',
			'reference-transaction',
		],
		cwd,
		timeoutMs,
	);
	return listed.exitCode === 0 && listed.stdout.split(/\r?\n/).includes(GUARD_NAME);
}

/**
 * What runBash checks before it starts a command: the workspace policy's verdict, then, under a
 * wider root, the git guard's environment.
 * @returns The environment to add, or the refusal to return instead of running the command.
 */
export async function bashPreflight(
	command: string,
	cwd: string,
	root: string | undefined,
): Promise<{ env: Record<string, string> } | { error: string }> {
	const policyError = checkBashWorkspacePolicy(command, cwd, root);
	return policyError ? { error: policyError } : await wideRootGitEnv(cwd, root);
}

function guardEnv(ownGitDir: string): Record<string, string> {
	const env: Record<string, string> = {
		AIDD_OWN_GIT_DIR: ownGitDir,
		GIT_CONFIG_COUNT: String(GUARD_CONFIG.length),
		GIT_OPTIONAL_LOCKS: '0',
	};
	GUARD_CONFIG.forEach(([key, value], index) => {
		env[`GIT_CONFIG_KEY_${index}`] = key;
		env[`GIT_CONFIG_VALUE_${index}`] = value;
	});
	return env;
}
