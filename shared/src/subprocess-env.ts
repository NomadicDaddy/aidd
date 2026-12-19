import type { BackendName } from './plan/types.ts';

import { TELEGRAM_BOT_TOKEN_ENV, WEB_AUTH_TOKEN_ENV } from './config/env-secrets.ts';
import { NO_CWD_EXE_SEARCH_ENV } from './lib/executables.ts';

/**
 * Allowed environment-variable exceptions.
 *
 * aidd's configuration rule is "JSON-only" (see .aidd/audits/TECHDEBT.md): persistent app
 * configuration must live in `~/.aidd/config.json`, never in `.env` files or arbitrary
 * `process.env.*` reads. Two narrow categories are exempted because the values are runtime
 * facts of the host shell or provider credentials that legitimately come from the parent
 * environment of the aidd process:
 *
 *   1. **Runtime/shell variables** (`runtimeEnvKeys`) — PATH, PATHEXT, HOME, etc. Needed for
 *      any spawned binary to resolve its dependencies on Windows and POSIX. These pass to every
 *      subprocess (tool and backend).
 *   2. **Provider credentials and per-CLI config overrides** (added in `backendEnvKeys`) — API
 *      keys and config-file overrides honored by the external coding-CLI processes that aidd
 *      invokes (Claude Code, Cline, Codex, OpenCode, KiloCode). These pass only to backend CLI
 *      subprocesses, not to internal tool subprocesses.
 *
 * `AIDD_WEB_AUTH_TOKEN` and `AIDD_TELEGRAM_BOT_TOKEN` (see `config/env-secrets.ts`) are a third
 * kind and belong in neither list: aidd consumes them itself, and no backend CLI has any use for
 * them. They exist so those credentials need not sit in `~/.aidd/config.json`, where an agent
 * reading the config file sweeps them into its provider's context; forwarding one to a spawned
 * CLI would hand it straight back. `test/scripts/env-key-registry.test.ts` pins their absence.
 *
 * Anything else — feature toggles, paths, settings — must go through `loadNativeFileConfig()`
 * and the JSON config file. Adding a new key here requires a concrete provider/toolchain
 * justification documented in the comment block above `backendEnvKeys`.
 *
 * The single exception inside the aidd codebase is `AIDD_NATIVE_SIMULATION`, a test/CI-only
 * toggle that short-circuits the native backend before any provider call. See
 * `src/agent/client.ts` for the read-site documentation.
 */
const runtimeEnvKeys = [
	'PATH',
	'Path',
	'PATHEXT',
	// Set by aidd at startup so Windows never looks for a bare command name in the working
	// directory; a child given this list must keep it, or its own children search the project
	// again (Roger #47346).
	NO_CWD_EXE_SEARCH_ENV,
	'SystemRoot',
	'SystemDrive',
	'WINDIR',
	'COMSPEC',
	'ProgramData',
	'ProgramFiles',
	'ProgramFiles(x86)',
	'PSModulePath',
	'HOME',
	'USERPROFILE',
	'APPDATA',
	'LOCALAPPDATA',
	'TMP',
	'TEMP',
	'SHELL',
	'TERM',
];

// Explicit named allowlist for backend CLI subprocesses. Each entry is justified by a concrete
// provider/toolchain requirement; do NOT reintroduce a prefix wildcard loop here. A prefix like
// `OPENAI_` or `CLAUDE_` would propagate unrelated third-party variables (e.g. OPENAI_LOG=debug,
// OPENAI_PROXY, CLAUDE_EVIL=1) verbatim into spawned CLIs — functionally equivalent to a
// `{ ...process.env }` spread. // allow-env-spread-policy
const backendEnvKeys = [
	...runtimeEnvKeys,
	// Anthropic / Claude Code credentials and routing.
	'ANTHROPIC_API_KEY',
	'ANTHROPIC_AUTH_TOKEN',
	'CLAUDE_CODE_API_KEY',
	// Cline credentials, provider credentials, and state location.
	'CLINE_API_KEY',
	'CLINE_DATA_DIR',
	'OPENROUTER_API_KEY',
	'AI_GATEWAY_API_KEY',
	'V0_API_KEY',
	// OpenAI credentials and endpoint override (used by OpenAI-compatible providers).
	'OPENAI_API_KEY',
	'OPENAI_BASE_URL',
	// aidd native backend OpenAI-compatible provider credentials and routing.
	'NATIVE_API_KEY',
	'ZHIPU_API_KEY',
	'XAI_API_KEY',
	'NATIVE_BASE_URL',
	'NATIVE_MODEL',
	'NATIVE_PROVIDER',
	// Codex (OpenAI CLI) auth + config locations.
	'CODEX_HOME',
	'CODEX_AUTH_TOKEN',
	// Per-CLI config file overrides.
	'OPENCODE_CONFIG',
	'KILOCODE_CONFIG',
	'ZRUN_CONFIG',
	// aidd native backend simulation toggle (test/CI only).
	'AIDD_NATIVE_SIMULATION',
	// Bun runtime install dir, required when a CLI is invoked via a Bun-managed binary.
	'BUN_INSTALL',
	// Node tuning (e.g. --max-old-space-size) for CLIs that shell into Node.
	'NODE_OPTIONS',
	// XDG dirs that the OpenCode/KiloCode/Codex CLIs honor for cache and config discovery.
	'XDG_CACHE_HOME',
	'XDG_CONFIG_HOME',
];

/**
 * Set to `1` in every process that acts for an agent: an external coding CLI aidd launches and the
 * native agent's bash tool. The repository's `pre-push` force-push guard reads it and refuses to
 * rewrite or delete remote history while it is set: those CLIs run with permission bypass, outside
 * aidd's bash deny-list, so the marker is what lets a git hook tell an agent's push from the
 * operator's own. aidd's own CLI reads it too, and refuses to start an agent run nested inside the
 * run that agent belongs to (cli/src/nested-run.ts).
 */
export const AGENT_MARKER_ENV = 'AIDD_AGENT';

/** The id of the aidd run an agent process acts for, set beside the marker so a refusal can name it. */
export const AGENT_RUN_ID_ENV = 'AIDD_AGENT_RUN_ID';

/**
 * The marker variables for a process that acts for an agent: the marker itself, and the id of the
 * run the agent belongs to when this process is that run (the CLI records it at run start).
 * @param source - The environment the run id is read from.
 * @returns The variables to add to the agent process's environment.
 */
export function agentMarkerEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
	const runId = source[AGENT_RUN_ID_ENV];
	return { [AGENT_MARKER_ENV]: '1', ...(runId ? { [AGENT_RUN_ID_ENV]: runId } : {}) };
}

/**
 * The environment without the agent marker, for processes that are not acting for the agent even
 * when an agent started them: the test suite's own CLI fixtures.
 * @param source - The environment to copy.
 * @returns A copy with the marker removed.
 */
export function withoutAgentMarker(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const env = { ...source };
	delete env[AGENT_MARKER_ENV];
	delete env[AGENT_RUN_ID_ENV];
	return env;
}

function pickEnv(keys: string[], source: NodeJS.ProcessEnv): Record<string, string> {
	const env: Record<string, string> = {};
	for (const key of keys) {
		const value = source[key];
		if (value !== undefined) env[key] = value;
	}
	return env;
}

export function buildToolSubprocessEnv(
	source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
	return pickEnv(runtimeEnvKeys, source);
}

export function buildBackendSubprocessEnv(
	overrideEnv: Record<string, string> = {},
	source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
	const env = pickEnv(backendEnvKeys, source);
	return { ...env, ...overrideEnv };
}

/**
 * Every credential the native backend reads (`providerKeys.ts`), compared in upper case. The panel
 * holds the selected provider's key in its environment, and only it and its native runs use one.
 */
const PROVIDER_SECRET_ENV = ['NATIVE_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY', 'ZHIPU_API_KEY'];

/**
 * The one provider key each external CLI reads: Codex takes `OPENAI_API_KEY` and Grok
 * `XAI_API_KEY`. Every other external CLI gets none of the four, and `NATIVE_API_KEY` and
 * `ZHIPU_API_KEY` reach no external CLI at all; only aidd's own native backend reads them.
 */
const CLI_PROVIDER_KEY: Partial<Record<BackendName, string>> = {
	codex: 'OPENAI_API_KEY',
	grok: 'XAI_API_KEY',
};

/**
 * The environment for the external coding CLI `backend` (Claude Code, Codex, Grok and the rest):
 * the backend allowlist plus the caller's overrides, with no provider key except the one that CLI
 * reads (`CLI_PROVIDER_KEY`). Those CLIs run their agent's shell outside aidd's policy, so a key
 * there is a key that agent can print. The rule applies to the merged environment, so an override
 * cannot carry a foreign key either, and names compare case-insensitively, as Windows reads them.
 * The key is chosen by the backend being started, never by its command name or path.
 */
export function buildExternalCliEnv(
	backend: BackendName,
	overrideEnv: Record<string, string> = {},
	source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
	const ownKey = CLI_PROVIDER_KEY[backend];
	const foreignKeys = new Set(PROVIDER_SECRET_ENV.filter((key) => key !== ownKey));
	return withoutNames({ ...pickEnv(backendEnvKeys, source), ...overrideEnv }, foreignKeys);
}

/** Variables no project command has a use for: aidd's own tokens and the provider keys. */
const PROJECT_COMMAND_SECRET_ENV = new Set([
	...PROVIDER_SECRET_ENV,
	TELEGRAM_BOT_TOKEN_ENV,
	WEB_AUTH_TOKEN_ENV,
]);

/** Variables none of aidd's helper scripts has a use for: the provider keys. */
const AIDD_SCRIPT_SECRET_ENV = new Set(PROVIDER_SECRET_ENV);

function withoutNames(source: NodeJS.ProcessEnv, names: Set<string>): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(source)) {
		if (value === undefined || names.has(key.toUpperCase())) continue;
		env[key] = value;
	}
	return env;
}

/**
 * The environment for one of aidd's own helper scripts that the panel's launcher runs, such as
 * `stop:web`: everything but the provider keys. aidd's tokens stay: those scripts resolve the
 * panel's own configuration, which reads them from the environment.
 */
export function buildAiddScriptEnv(
	source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
	return withoutNames(source, AIDD_SCRIPT_SECRET_ENV);
}

/**
 * The environment for a command that is the project's own: its start and stop scripts, a
 * template's init command, its quality gate.
 *
 * These are not aidd's code, and they legitimately need the operator's ordinary environment, so
 * the allowlists above do not fit. What they must not receive is aidd's own credentials, the
 * provider keys included. The panel's terminal takes this environment too. A
 * `Bun.spawn` with no `env` hands the child everything, including `AIDD_WEB_AUTH_TOKEN` and
 * `AIDD_TELEGRAM_BOT_TOKEN`, so a project script that dumps its environment into a file puts the
 * panel's token where the next agent reads it. Windows treats names without regard to case.
 */
export function buildProjectCommandEnv(
	source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
	return withoutNames(source, PROJECT_COMMAND_SECRET_ENV);
}
