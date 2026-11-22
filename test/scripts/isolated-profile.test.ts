import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import {
	isCredentialVariable,
	ISOLATED_HOME_ENV,
	isolatedProfilePath,
	isolatedTestEnv,
	isolationProblem,
	prepareIsolatedProfile,
} from '../../scripts/lib/test-run/isolated-profile.ts';
import { readActiveTestRun } from '../../scripts/lib/test-run-lock.ts';
import { testTempRootFor } from '../../scripts/lib/test-temp-root.ts';
import { getUserConfigPath } from '../../shared/src/config/read.ts';

// test-suite-never-reads-the-user-config: a test that drove the real CLI read ~/.aidd/config.json
// and ZHIPU_API_KEY and sent a real run summary to the provider during the gate (#62350).

const repoRoot = join(import.meta.dir, '..', '..');

describe('isolatedTestEnv', () => {
	const operator = {
		AIDD_WEB_AUTH_TOKEN: 'real-web-token',
		GITHUB_TOKEN: 'real-gh',
		NATIVE_BASE_URL: 'https://example.invalid',
		PATH: '/usr/bin',
		USERPROFILE: 'D:/operator-home',
		XAI_API_KEY: 'real-xai',
		ZHIPU_API_KEY: 'real-zhipu',
	};

	test('drops every credential and routing variable and keeps the rest', () => {
		const env = isolatedTestEnv(operator, 'D:/tmp/profile');
		for (const name of [
			'ZHIPU_API_KEY',
			'XAI_API_KEY',
			'AIDD_WEB_AUTH_TOKEN',
			'GITHUB_TOKEN',
			'NATIVE_BASE_URL',
		])
			expect(env[name]).toBeUndefined();
		expect(env.PATH).toBe('/usr/bin');
	});

	test('points HOME and USERPROFILE at the isolated profile and names it', () => {
		const env = isolatedTestEnv(operator, 'D:/tmp/profile');
		expect(env.HOME).toBe('D:/tmp/profile');
		expect(env.USERPROFILE).toBe('D:/tmp/profile');
		expect(env[ISOLATED_HOME_ENV]).toBe('D:/tmp/profile');
	});

	// Morticia F-2: per-user config and cache roots move into the profile too.
	test('redirects APPDATA, LOCALAPPDATA and the XDG roots into the profile', () => {
		const env = isolatedTestEnv(
			{ ...operator, APPDATA: 'D:/operator-home/AppData/Roaming', XDG_CONFIG_HOME: 'D:/x' },
			'D:/tmp/profile',
		);
		for (const name of ['APPDATA', 'LOCALAPPDATA', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME'])
			expect(env[name]).toBe(join('D:/tmp/profile', name));
	});

	test("keeps Bun's install cache on the operator's own cache", () => {
		expect(isolatedTestEnv(operator, 'D:/tmp/profile').BUN_INSTALL_CACHE_DIR).toContain('.bun');
		expect(
			isolatedTestEnv({ ...operator, BUN_INSTALL_CACHE_DIR: 'E:/cache' }, 'D:/tmp/profile')
				.BUN_INSTALL_CACHE_DIR,
		).toBe('E:/cache');
	});
});

describe('isCredentialVariable', () => {
	// Morticia R-1: every credential and config location subprocess-env.ts forwards to a backend.
	test('withholds every key, token, endpoint and backend config location', () => {
		for (const name of [
			'ZHIPU_API_KEY',
			'XAI_API_KEY',
			'OPENAI_API_KEY',
			'NATIVE_API_KEY',
			'ANTHROPIC_API_KEY',
			'ANTHROPIC_AUTH_TOKEN',
			'CLAUDE_CODE_API_KEY',
			'CLINE_API_KEY',
			'OPENROUTER_API_KEY',
			'AI_GATEWAY_API_KEY',
			'V0_API_KEY',
			'CODEX_AUTH_TOKEN',
			'AIDD_WEB_AUTH_TOKEN',
			'AIDD_TELEGRAM_BOT_TOKEN',
			'CLIENT_SECRET',
			'NATIVE_BASE_URL',
			'OPENAI_BASE_URL',
			'CODEX_HOME',
			'CLINE_DATA_DIR',
			'OPENCODE_CONFIG',
			'KILOCODE_CONFIG',
			'ZRUN_CONFIG',
			// Morticia F-4: keys, passwords and credential files outside the AI providers.
			'AWS_SECRET_ACCESS_KEY',
			'DATABASE_PASSWORD',
			'GOOGLE_APPLICATION_CREDENTIALS',
		])
			expect(isCredentialVariable(name)).toBe(true);
		for (const name of [
			'PATH',
			'HOME',
			'BUN_INSTALL_CACHE_DIR',
			'NODE_OPTIONS',
			'TOKENIZER_MODE',
		])
			expect(isCredentialVariable(name)).toBe(false);
	});
});

describe('isolationProblem', () => {
	const profile = 'D:/tmp/profile';
	const owned = {
		env: { [ISOLATED_HOME_ENV]: profile, PATH: '/usr/bin' } as NodeJS.ProcessEnv,
		expectedProfile: profile,
		home: profile,
		ownedByWrapper: true,
		userConfigExists: false,
	};
	const direct = {
		...owned,
		env: { PATH: '/usr/bin' },
		home: 'D:/operator-home',
		ownedByWrapper: false,
	};

	test('passes the isolated profile', () => {
		expect(isolationProblem(owned)).toBeUndefined();
	});

	// Roger #62372: ownership comes from the lock, so a wrapper-owned run must carry the marker,
	// and the marker must name this checkout's profile, with no aidd config in it.
	test('refuses a wrapper-owned run whose marker is missing', () => {
		expect(isolationProblem({ ...owned, env: { PATH: '/usr/bin' } })).toContain(
			'marker is missing',
		);
	});

	test("refuses a marker naming anything but this checkout's profile", () => {
		const env = { [ISOLATED_HOME_ENV]: 'D:/operator-home', PATH: '/usr/bin' };
		expect(isolationProblem({ ...owned, env, home: 'D:/operator-home' })).toContain(
			"not this checkout's profile",
		);
	});

	test('refuses a home that is not the profile', () => {
		expect(isolationProblem({ ...owned, home: 'D:/operator-home' })).toContain(
			'not the isolated profile',
		);
	});

	test('refuses an aidd user config in the profile', () => {
		expect(isolationProblem({ ...owned, userConfigExists: true })).toContain(
			'aidd user config',
		);
	});

	test('refuses a withheld variable under the wrapper', () => {
		const env = { ...owned.env, ZHIPU_API_KEY: 'x' };
		expect(isolationProblem({ ...owned, env })).toContain('ZHIPU_API_KEY');
	});

	// Roger #62365, Morticia #62367: a direct `bun test` cannot isolate itself, so it fails closed
	// whenever it could reach the operator's profile or keys, and passes on a clean machine.
	test('fails a direct bun test that would inherit a key', () => {
		expect(
			isolationProblem({ ...direct, env: { PATH: '/usr/bin', XAI_API_KEY: 'x' } }),
		).toContain('XAI_API_KEY');
	});

	test('fails a direct bun test that would read an aidd profile', () => {
		expect(isolationProblem({ ...direct, userConfigExists: true })).toContain(
			'your aidd profile',
		);
	});

	test('passes a direct bun test on a clean machine, as in CI', () => {
		expect(isolationProblem(direct)).toBeUndefined();
	});

	// A marker in a direct run proves nothing: ownership is the lock's, so it is judged as direct.
	test('judges a direct run carrying a marker as direct', () => {
		const env = { [ISOLATED_HOME_ENV]: profile, XAI_API_KEY: 'x' };
		expect(isolationProblem({ ...direct, env })).toContain('a direct `bun test`');
	});
});

// The wrapper records the `bun test` it spawned on the lock; a run it owns is a `bun run test`.
const wrapperOwnsRun = [process.pid, process.ppid].includes(
	readActiveTestRun(repoRoot)?.testParentPid ?? -1,
);

describe('under bun run test', () => {
	// The suite's own process is isolated, so the user config path it resolves is inside the
	// isolated profile under testTempRoot, never the operator's ~/.aidd. On the pre-change runner
	// the wrapper owns the run but isolates nothing, so this fails there.
	test.skipIf(!wrapperOwnsRun)('resolves the user config inside the isolated profile', () => {
		expect(getUserConfigPath().startsWith(testTempRootFor(repoRoot))).toBe(true);
		expect(
			isolationProblem({
				env: process.env,
				expectedProfile: isolatedProfilePath(repoRoot),
				home: process.env.USERPROFILE ?? '',
				ownedByWrapper: true,
				userConfigExists: false,
			}),
		).toBeUndefined();
	});

	// The direct path, end to end: a `bun test` started without the wrapper's isolation marker and
	// with a key in its environment is refused by the preload before any test runs.
	test.skipIf(!wrapperOwnsRun)(
		'the preload refuses a direct bun test that would see a key',
		() => {
			const env: NodeJS.ProcessEnv = { ...process.env, XAI_API_KEY: 'decoy-not-a-key' }; // allow-env-spread-policy
			delete env[ISOLATED_HOME_ENV];
			const direct = Bun.spawnSync(
				[process.execPath, 'test', 'test/scripts/isolated-profile.test.ts'],
				{ cwd: repoRoot, env, stderr: 'pipe', stdout: 'pipe', windowsHide: true },
			);
			expect(direct.exitCode).toBe(1);
			expect(direct.stderr.toString()).toContain('would inherit XAI_API_KEY');
		},
	);

	// Morticia's suggestion: a child a test spawns without its own env, as the benchmark harness
	// spawns the real CLI, inherits the isolated profile and no key.
	test.skipIf(!wrapperOwnsRun)('a child spawned without an env sees the isolated profile', () => {
		const child = Bun.spawnSync(
			[
				process.execPath,
				'-e',
				"console.log(JSON.stringify({ home: require('node:os').homedir(), zhipu: process.env.ZHIPU_API_KEY ?? null }))",
			],
			{ stderr: 'pipe', stdout: 'pipe', windowsHide: true },
		);
		const seen = JSON.parse(child.stdout.toString()) as { home: string; zhipu: null | string };
		expect(seen.home.startsWith(testTempRootFor(repoRoot))).toBe(true);
		expect(seen.zhipu).toBeNull();
	});

	test('the isolated profile holds only a test git identity', () => {
		const profile = prepareIsolatedProfile(repoRoot);
		expect(profile.startsWith(testTempRootFor(repoRoot))).toBe(true);
		expect(readFileSync(join(profile, '.gitconfig'), 'utf8')).toContain('tests@aidd.invalid');
	});
});
