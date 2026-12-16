import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { boundedCommand } from '../../run-provenance-resolve.ts';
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
	"ERROR: this run's git guard could not be set up, so the command was not run. A run with no project needs the git its bash runs to confirm the run's own repository and to list a config-defined reference-transaction hook (hook.<name>.command, Git 2.54 or later), each within 10 seconds";

/** The bash a command runs under and the environment it starts with, before the guard's. */
export interface BashLaunch {
	bash: string;
	env: Record<string, string>;
}

/**
 * The environment a bash call adds when its root is wider than its working directory (a no-project
 * scheduled run). The shell policy judges the command it is given; this reaches every git process
 * that command starts, however it starts it (#100849):
 * - A config-defined reference-transaction hook, given through GIT_CONFIG_COUNT so children inherit
 *   it, aborts any branch, tag or HEAD update outside the run's own repository (#65722). It runs
 *   beside the repository's own hooks, so their checks still apply (#100903, #100904).
 * - GIT_OPTIONAL_LOCKS=0 keeps `status` and `diff` in other repositories from refreshing their index.
 *
 * Both probes run `git` through the command's own bash and environment, so the git that confirms
 * the guard is the one the command's `git` resolves to, whichever installation that bash is from
 * (#100936). The second probe runs under the guard's environment itself.
 *
 * It guards against accidental updates by git that honours the inherited configuration. It does not
 * stop a child's `reset --hard` or `checkout` changing another checkout's files before the update is
 * refused, index writes, a child that drops this environment or overrides it with its own
 * `-c hook.aiddguard.command=…`, a different git a child names by its full path, or a program that
 * writes `.git` without git.
 * @returns Nothing for any other run; for a wide-root run, the environment, or an error when git
 * cannot confirm the run's own repository and the guard within the deadline (the call is refused).
 */
export async function wideRootGitEnv(
	cwd: string,
	root: string | undefined,
	launch: BashLaunch,
	timeoutMs = WIDE_ROOT_PROBE_TIMEOUT_MS,
): Promise<{ env: Record<string, string> } | { error: string }> {
	if (root === undefined || resolve(root) === resolve(cwd)) return { env: {} };
	const own = await gitThroughBash(['rev-parse', '--absolute-git-dir'], cwd, launch, timeoutMs);
	const ownGitDir = own.stdout.trim();
	if (own.exitCode !== 0 || ownGitDir === '') return { error: WIDE_ROOT_GUARD_UNAVAILABLE };
	const env = guardEnv(ownGitDir);
	const guarded = { bash: launch.bash, env: { ...launch.env, ...env } };
	return (await guardListed(cwd, guarded, timeoutMs))
		? { env }
		: { error: WIDE_ROOT_GUARD_UNAVAILABLE };
}

/** Whether git, under the guard's environment, lists the guard among reference-transaction's hooks. */
async function guardListed(cwd: string, guarded: BashLaunch, timeoutMs: number): Promise<boolean> {
	const listed = await gitThroughBash(
		['hook', 'list', 'reference-transaction'],
		cwd,
		guarded,
		timeoutMs,
	);
	return listed.exitCode === 0 && listed.stdout.split(/\r?\n/).includes(GUARD_NAME);
}

/** `git <args>` as the command's bash runs it, its arguments passed through untouched. */
function gitThroughBash(
	args: readonly string[],
	cwd: string,
	launch: BashLaunch,
	timeoutMs: number,
): ReturnType<typeof boundedCommand> {
	return boundedCommand(
		[launch.bash, '-c', 'exec git "$@"', 'git', ...args],
		cwd,
		timeoutMs,
		launch.env,
	);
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
	launch: BashLaunch,
): Promise<{ env: Record<string, string> } | { error: string }> {
	const policyError = checkBashWorkspacePolicy(command, cwd, root);
	return policyError ? { error: policyError } : await wideRootGitEnv(cwd, root, launch);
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
