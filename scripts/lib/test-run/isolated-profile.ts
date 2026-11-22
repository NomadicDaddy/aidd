import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { testTempRootFor } from '../test-temp-root.ts';

/**
 * The test suite must never read the operator's profile or keys (test-suite-never-reads-the-user-
 * config). On 2026-11-21 a test that drives the real CLI picked up ~/.aidd/config.json and the
 * ZHIPU_API_KEY in the environment, and sent a real run summary to the provider (#62350). aidd reads
 * the user config at metadataPath(homedir(), 'config.json'), and homedir() follows USERPROFILE and
 * HOME, so every test phase gets both pointed at a profile under testTempRoot that holds no aidd
 * config, and runs without any credential variable.
 *
 * The contract for tests that spawn children: a child spawned with no `env`, or with one copied
 * from the test's own process environment, inherits this profile. On Windows a child given an env without
 * USERPROFILE resolves the operator's real profile, so a test that builds an env from scratch must
 * carry USERPROFILE and HOME over (Morticia F-3; no test does that today).
 */

/** Per-user config and cache roots other tools read; each is redirected into the profile. */
const USER_DIRECTORIES = ['APPDATA', 'LOCALAPPDATA', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME'] as const;

/** Set on every isolated test process, naming its profile, so the preload can check it. */
export const ISOLATED_HOME_ENV = 'AIDD_TEST_ISOLATED_HOME';

/**
 * Variables a test must not inherit although their names carry no key: endpoint overrides that
 * route a key-bearing call, and the CLI backends' config locations, which point outside the
 * isolated profile at the operator's own settings and credentials (shared/src/subprocess-env.ts
 * forwards them to spawned backends; Morticia R-1, 2026-11-22).
 */
const PROFILE_VARIABLES = new Set([
	'ANTHROPIC_BASE_URL',
	'CLINE_DATA_DIR',
	'CODEX_HOME',
	'KILOCODE_CONFIG',
	'NATIVE_BASE_URL',
	'OPENAI_BASE_URL',
	'OPENCODE_CONFIG',
	'ZRUN_CONFIG',
]);

/**
 * True for a variable a test process must not inherit: any key, token, secret, password or
 * credential file (every name ending `_API_KEY`, `_ACCESS_KEY`, `_TOKEN`, `_SECRET`, `_PASSWORD`
 * or `_CREDENTIALS`, which covers ZHIPU_API_KEY, XAI_API_KEY, OPENAI_API_KEY, NATIVE_API_KEY,
 * ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, CLAUDE_CODE_API_KEY, CLINE_API_KEY, OPENROUTER_API_KEY,
 * AI_GATEWAY_API_KEY, V0_API_KEY, CODEX_AUTH_TOKEN, the aidd tokens, AWS_SECRET_ACCESS_KEY and
 * GOOGLE_APPLICATION_CREDENTIALS; Morticia F-4), and each name in {@link PROFILE_VARIABLES}.
 * @param name The variable's name.
 * @returns True when the variable is withheld from test processes.
 */
export function isCredentialVariable(name: string): boolean {
	return (
		/(?:_API_KEY|_ACCESS_KEY|_TOKEN|_SECRET|_PASSWORD|_CREDENTIALS)$/i.test(name) ||
		PROFILE_VARIABLES.has(name.toUpperCase())
	);
}

/**
 * The isolated profile one checkout's test runs use: always the same folder under its testTempRoot.
 * @param projectRoot The repository root.
 * @returns The profile directory.
 */
export function isolatedProfilePath(projectRoot: string): string {
	return join(testTempRootFor(projectRoot), 'profile');
}

/** What the preload knows about the process it runs in. */
export interface IsolationFacts {
	readonly env: NodeJS.ProcessEnv;
	/** This checkout's isolated profile, from {@link isolatedProfilePath}. */
	readonly expectedProfile: string;
	/** The home folder the process resolves, as homedir() does. */
	readonly home: string;
	/** Whether the test-run lock shows the wrapper owns this run (not the marker; Roger #62372). */
	readonly ownedByWrapper: boolean;
	/** Whether an aidd user config exists in that home. */
	readonly userConfigExists: boolean;
}

/**
 * What is wrong with a test process's isolation, or undefined when nothing is. Ownership comes from
 * the test-run lock, never from the marker. Under the wrapper the marker must be present and name
 * this checkout's profile, the home must be that profile, it must hold no aidd config, and no
 * withheld variable may be set (Roger #62372, Morticia on 89e27b0e). A direct `bun test` cannot
 * isolate itself, so it fails closed whenever it could reach the operator's aidd profile or keys,
 * and runs on a clean machine, as in CI.
 * @param facts What the preload observed.
 * @returns The problem, or undefined.
 */
export function isolationProblem(facts: IsolationFacts): string | undefined {
	const { env, expectedProfile, home, ownedByWrapper, userConfigExists } = facts;
	const credentials = Object.keys(env).filter(isCredentialVariable).sort();
	if (!ownedByWrapper) {
		const focused = 'run `bun run test <file>` instead, which isolates the profile and keys';
		if (credentials.length > 0)
			return `a direct \`bun test\` would inherit ${credentials.join(', ')}; ${focused}`;
		if (userConfigExists)
			return `a direct \`bun test\` would read your aidd profile; ${focused}`;
		return undefined;
	}
	const marker = env[ISOLATED_HOME_ENV];
	if (marker === undefined)
		return 'the wrapper owns this run, but its isolation marker is missing';
	if (marker !== expectedProfile)
		return `the isolation marker names ${marker}, not this checkout's profile ${expectedProfile}`;
	if (home !== expectedProfile)
		return `homedir() is ${home}, not the isolated profile ${expectedProfile}`;
	if (userConfigExists) return 'an aidd user config exists in the isolated profile';
	if (credentials.length > 0) return `withheld variables are set: ${credentials.join(', ')}`;
	return undefined;
}

/**
 * Creates the isolated profile for one test run: an empty home with only a .gitconfig, so fixture
 * repositories can still commit. It lives under testTempRoot, which each run sweeps.
 * @param projectRoot The repository root.
 * @returns The profile directory.
 */
export function prepareIsolatedProfile(projectRoot: string): string {
	const home = isolatedProfilePath(projectRoot);
	for (const name of USER_DIRECTORIES) mkdirSync(join(home, name), { recursive: true });
	writeFileSync(
		join(home, '.gitconfig'),
		'[user]\n\tname = aidd tests\n\temail = tests@aidd.invalid\n[init]\n\tdefaultBranch = main\n',
	);
	return home;
}

/**
 * The environment one test phase runs with: the given one without any credential variable, with
 * HOME and USERPROFILE at the isolated profile, and the per-user config and cache roots (APPDATA,
 * LOCALAPPDATA, XDG_CONFIG_HOME, XDG_CACHE_HOME) redirected into it, so no backend a test starts
 * reads the operator's settings there either (Morticia F-2). Bun's install cache follows the home
 * folder, so it is pinned to the operator's own cache, keeping installs and bunx offline.
 * @param source The environment to start from.
 * @param home The isolated profile.
 * @returns The phase environment.
 */
export function isolatedTestEnv(source: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const [name, value] of Object.entries(source)) {
		if (!isCredentialVariable(name)) env[name] = value;
	}
	env.BUN_INSTALL_CACHE_DIR ??= join(homedir(), '.bun', 'install', 'cache');
	for (const name of USER_DIRECTORIES) env[name] = join(home, name);
	env.HOME = home;
	env.USERPROFILE = home;
	env[ISOLATED_HOME_ENV] = home;
	return env;
}
