import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { TELEGRAM_BOT_TOKEN_ENV, WEB_AUTH_TOKEN_ENV } from '../../shared/src/config/env-secrets.ts';
import {
	buildAiddScriptEnv,
	buildBackendSubprocessEnv,
	buildExternalCliEnv,
	buildProjectCommandEnv,
} from '../../shared/src/subprocess-env.ts';

const repoRoot = join(import.meta.dir, '..', '..');

// Found by the 2026-10-01 secret-handling audit: project start commands, a template's init command
// and the completion-recovery gate were spawned with no `env`, which hands the child the whole
// parent environment, including the panel's own tokens when they are supplied by environment.
describe('the environment given to a project-owned command', () => {
	test("leaves out aidd's own credentials and keeps the rest", () => {
		const env = buildProjectCommandEnv({
			[TELEGRAM_BOT_TOKEN_ENV]: 'bot',
			[WEB_AUTH_TOKEN_ENV]: 'panel',
			DATABASE_URL: 'postgres://app',
			PATH: '/usr/bin',
			UNSET: undefined,
		});

		expect(env).toEqual({ DATABASE_URL: 'postgres://app', PATH: '/usr/bin' });
	});

	// The panel holds the selected provider's key in its environment (Phillip #102017), so a project
	// command must not receive it: a project script, a dependency audit or a git hook could hand it
	// to the agent's provider.
	test('leaves out every provider key the native backend reads, in any case', () => {
		const env = buildProjectCommandEnv({
			DATABASE_URL: 'postgres://app',
			native_api_key: 'native',
			OpenAI_Api_Key: 'openai',
			PATH: '/usr/bin',
			XAI_API_KEY: 'xai',
			Zhipu_Api_Key: 'zhipu',
			ZHIPU_BASE_URL_NOTE: 'kept',
		});

		expect(env).toEqual({
			DATABASE_URL: 'postgres://app',
			PATH: '/usr/bin',
			ZHIPU_BASE_URL_NOTE: 'kept',
		});
	});

	test('an external coding CLI gets no native-only key, and keeps the keys it uses', () => {
		const env = buildExternalCliEnv(
			{ AIDD_AGENT: '1' },
			{
				ANTHROPIC_API_KEY: 'anthropic',
				NATIVE_API_KEY: 'native',
				OPENAI_API_KEY: 'openai',
				PATH: '/usr/bin',
				UNLISTED: 'dropped',
				XAI_API_KEY: 'xai',
				ZHIPU_API_KEY: 'zhipu',
			},
		);

		expect(env).toEqual({
			AIDD_AGENT: '1',
			ANTHROPIC_API_KEY: 'anthropic',
			OPENAI_API_KEY: 'openai',
			PATH: '/usr/bin',
			XAI_API_KEY: 'xai',
		});
		expect(buildBackendSubprocessEnv({}, { ZHIPU_API_KEY: 'zhipu' })).toEqual({
			ZHIPU_API_KEY: 'zhipu',
		});
	});

	test("the panel's terminal and every external CLI spawn use those environments", async () => {
		const terminal = await readFile(
			join(repoRoot, 'backend/src/services/terminal/sessionManager.ts'),
			'utf8',
		);
		expect(terminal).toContain('env: buildProjectCommandEnv(),');
		expect(terminal).not.toContain('...process.env');
		const cli = await readFile(join(repoRoot, 'shared/src/backends/process.ts'), 'utf8');
		expect(cli).toContain('env: buildExternalCliEnv(');
		expect(cli).not.toContain('buildBackendSubprocessEnv');
	});

	// Roger and Carl on infra 807b740: the launcher puts the key in its own environment, and
	// start:web's stop:web children inherited it without any use for it.
	test("aidd's helper scripts get no provider key, and keep the panel's token", () => {
		const env = buildAiddScriptEnv({
			[WEB_AUTH_TOKEN_ENV]: 'web',
			PATH: '/usr/bin',
			Zhipu_Api_Key: 'zhipu',
			openai_api_key: 'openai',
			NATIVE_API_KEY: 'native',
			XAI_API_KEY: 'xai',
		});
		expect(env).toEqual({ [WEB_AUTH_TOKEN_ENV]: 'web', PATH: '/usr/bin' });
	});

	test("start:web's stop:web spawns both use the helper-script environment", async () => {
		const source = await readFile(join(repoRoot, 'scripts/start-web.ts'), 'utf8');
		const stops = source
			.split("Bun.spawnSync([process.execPath, 'run', 'stop:web'], {")
			.slice(1);
		expect(stops).toHaveLength(2);
		for (const stop of stops) {
			expect(stop.slice(0, stop.indexOf('})'))).toContain('env: buildAiddScriptEnv(),');
		}
	});

	test('matches the names without regard to case, as Windows does', () => {
		const env = buildProjectCommandEnv({
			[TELEGRAM_BOT_TOKEN_ENV.toLowerCase()]: 'bot',
			Aidd_Web_Auth_Token: 'panel',
			Path: 'C:/Windows',
		});

		expect(env).toEqual({ Path: 'C:/Windows' });
	});

	// The gate that forbids spreading the environment cannot see an omitted `env`, which inherits
	// everything. These are the spawns that run a project's own code, so each is pinned here.
	test.each([
		['backend/src/services/appLauncher/launchProcess.ts', 2],
		['backend/src/services/project/spernakitInit.ts', 1],
		['cli/src/orchestrator/run/completion-recovery.ts', 1],
	])('every spawn in %s passes that environment', async (file, spawns) => {
		const source = await readFile(join(repoRoot, file), 'utf8');
		const calls = source.split('Bun.spawn(').slice(1);

		expect(calls).toHaveLength(spawns);
		for (const call of calls) {
			const options = call.slice(0, call.indexOf('});'));
			expect(options).toContain('env: buildProjectCommandEnv()');
		}
	});
});
