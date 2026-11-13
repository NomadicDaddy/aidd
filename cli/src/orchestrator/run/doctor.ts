import type { BackendName } from 'aidd-shared/plan/types';
import type { RunPlan } from 'aidd-shared/plan/types';

import {
	augmentEnvPathForGitBash,
	resolveBashExecutable,
} from 'aidd-shared/agent/tools/bash-runtime';
import { resolveCommand } from 'aidd-shared/backends/process-command';
import {
	configFileCredentials,
	getUserConfigPath,
	type PartialAiddConfig,
	readConfig,
} from 'aidd-shared/config';
import { runRepoDir } from 'aidd-shared/plan/types';
import { buildProjectCommandEnv, buildToolSubprocessEnv } from 'aidd-shared/subprocess-env';

export interface DoctorProbeResult {
	detail?: string;
	ok: boolean;
}

export type DoctorProber = (
	cmd: string[],
	cwd: string,
	timeoutMs: number,
	env?: Record<string, string>,
) => Promise<DoctorProbeResult>;

export interface PreflightDoctorDeps {
	prober?: DoctorProber | undefined;
	/** The user config file's own content, before environment credentials are applied. */
	readUserConfig?: (() => Promise<PartialAiddConfig>) | undefined;
}

export type PreflightDoctorResult = { ok: false; summary: string } | { ok: true; warning?: string };

const probeTimeoutMs = 3000;

const backendCliBinaries: Partial<Record<BackendName, string>> = {
	'claude-code': 'claude',
	cline: 'cline',
	codex: 'codex',
	grok: 'grok',
	kilocode: 'kilo',
	opencode: 'opencode',
};

async function spawnProbe(
	cmd: string[],
	cwd: string,
	timeoutMs: number,
	// A caller's explicit env (the native tool probe's) wins; otherwise the operator's environment
	// without the panel's credentials, never the inherited whole (Roger #47142).
	env: Record<string, string> = buildProjectCommandEnv(),
): Promise<DoctorProbeResult> {
	try {
		// Resolved against the env the probe runs under; an unresolved CLI reads as missing, never
		// as whatever the project holds under that name (Roger #47346).
		const [name = '', ...args] = cmd;
		const proc = Bun.spawn([resolveCommand(name, env), ...args], {
			cwd,
			env,
			stderr: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		});
		const timer = setTimeout(() => proc.kill(), timeoutMs);
		const exitCode = await proc.exited;
		clearTimeout(timer);
		if (exitCode === 0) return { ok: true };
		const stderr = (await new Response(proc.stderr).text()).trim();
		const stdout = (await new Response(proc.stdout).text()).trim();
		const firstLine = (stderr || stdout).split('\n')[0] ?? '';
		return { detail: `exit ${exitCode}${firstLine ? `: ${firstLine}` : ''}`, ok: false };
	} catch (err) {
		// Bun.spawn throws ENOENT for a missing binary instead of returning a non-zero exit.
		return { detail: err instanceof Error ? err.message : String(err), ok: false };
	}
}

/**
 * A non-fatal note when the user config file itself holds a credential. The native agent's shell
 * policy bounds the paths a command names, not what a program it starts reads (AGENT_TOOL_SANDBOX,
 * residual privileges): an awk one-liner reading `ENVIRON["HOME"] "/.aidd/config.json"` passes
 * every check, and an external backend CLI is not bounded at all. Only a file with no credential
 * in it is safe, and every credential it can hold has an environment variable instead.
 */
async function configCredentialWarning(
	readUserConfig: () => Promise<PartialAiddConfig>,
): Promise<string | undefined> {
	let config: PartialAiddConfig;
	try {
		config = await readUserConfig();
	} catch {
		// An unreadable config fails the run earlier, in resolveConfig, with its own message.
		return undefined;
	}
	const found = configFileCredentials(config);
	if (found.length === 0) return undefined;
	// A provider aidd has no variable for can only come from NATIVE_API_KEY, which overrides the key
	// of every provider the native client uses. Say so rather than promise a variable that is not
	// there, and leave that precedence alone.
	const listed = found
		.map((entry) =>
			entry.envVar
				? `${entry.path} (set ${entry.envVar} instead)`
				: `${entry.path} (no variable of its own; NATIVE_API_KEY can supply it, but it overrides every provider's key for native runs)`,
		)
		.join(', ');
	return `preflight doctor: warning: the user config file holds credentials: ${listed}. Any program an agent starts can read that file whatever the shell policy allows; move each value you can to its environment variable and remove it from the file.`;
}

/**
 * Fast environment sanity check before the first iteration: is the backend CLI runnable, and
 * (for the native family) can the resolved bash actually execute the workspace toolchain?
 * Catch a broken environment before the agent spends its run budget fighting toolchain errors.
 * The check should complete in a few seconds.
 * Skippable via config `preflightDoctor: false` or AIDD_SKIP_DOCTOR=1.
 */
export async function runPreflightDoctor(
	plan: RunPlan,
	deps: PreflightDoctorDeps = {},
): Promise<PreflightDoctorResult> {
	if (plan.outputPolicy.preflightDoctor === false) return { ok: true };
	if (process.env.AIDD_SKIP_DOCTOR === '1') return { ok: true };
	if (plan.simulation) return { ok: true };
	const prober = deps.prober ?? spawnProbe;
	const cwd = runRepoDir(plan);
	const warning = await configCredentialWarning(
		deps.readUserConfig ?? (() => readConfig(getUserConfigPath())),
	);
	const passed: PreflightDoctorResult = warning ? { ok: true, warning } : { ok: true };

	const cliBinary = backendCliBinaries[plan.backend];
	if (cliBinary !== undefined) {
		const probe = await prober([cliBinary, '--version'], cwd, probeTimeoutMs);
		if (!probe.ok) {
			return {
				ok: false,
				summary: `preflight doctor: backend CLI '${cliBinary}' is not runnable (${probe.detail ?? 'unknown failure'}) — install or update it, or pick another backend`,
			};
		}
		return passed;
	}

	// Native family: the agent's bash tool must exist and be able to run the workspace
	// toolchain. The probe runs through the resolved bash with the SAME env the shell tool
	// spawns with (Git-toolchain-augmented PATH): `bun --version` catches the WSL-bash trap
	// ("Exec format error") and a missing bun, and `command -v cat/cp` catches a bash whose
	// coreutils are unreachable even when bun.exe resolves through a stock Windows PATH.
	const bash = resolveBashExecutable();
	if ('error' in bash) {
		return { ok: false, summary: `preflight doctor: ${bash.error}` };
	}
	const probe = await prober(
		[bash.path, '-c', 'bun --version && command -v cat && command -v cp'],
		cwd,
		probeTimeoutMs,
		augmentEnvPathForGitBash(bash.path, buildToolSubprocessEnv()),
	);
	if (!probe.ok) {
		return {
			ok: false,
			summary: `preflight doctor: '${bash.path}' cannot run the workspace toolchain (bun/coreutils probe failed: ${probe.detail ?? 'unknown failure'}) — gates like 'bun run …' would never pass. Fix PATH/bash (set AIDD_BASH to Git Bash on Windows) before re-running.`,
		};
	}
	return passed;
}
