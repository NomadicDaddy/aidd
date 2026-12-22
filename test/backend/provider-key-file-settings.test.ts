import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { resolveMergedConfig } from 'aidd-shared/config';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { WebContext } from '../../backend/src/context.ts';

import { missingProviderKeyLines } from '../../backend/src/providerKeyWarnings.ts';
import { createSettingsRoutes } from '../../backend/src/routes/settings.ts';
import { SettingsService } from '../../backend/src/services/settingsService.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempRoot } from '../_helpers/temp.ts';

// remediation-20261221-panel-started-outside-its-launcher-has-no-provider-key: what the panel
// reports, refuses and says at startup about a key file. Every key here is made up.
const root = join(testTempRoot, 'provider-key-file-settings-tests');
const configPath = join(root, 'config.json');
const keyFile = join(root, 'key.txt');
const FILE_KEY = 'made-up-file-key.0123456789';
const elsewhere = 'https://elsewhere.example/v1';
const scrubbedKeys = ['NATIVE_API_KEY', 'ZHIPU_API_KEY'];
const savedKeys = new Map<string, string | undefined>();

const userConfig = {
	cli: 'native' as const,
	directAi: { enabled: true, provider: 'zhipu' },
	providers: { zhipu: { apiKeyFile: keyFile } },
};

beforeAll(async () => {
	for (const key of scrubbedKeys) {
		savedKeys.set(key, process.env[key]);
		delete process.env[key];
	}
	await mkdir(root, { recursive: true });
	await writeFile(keyFile, FILE_KEY);
});

beforeEach(async () => {
	await writeFile(configPath, JSON.stringify(userConfig));
});

afterAll(async () => {
	for (const [key, value] of savedKeys) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	await removeTempTree(root);
});

function resolved(config: Parameters<typeof resolveMergedConfig>[0]) {
	return resolveMergedConfig(config, { baseDir: root });
}

function settings() {
	const config = resolved(userConfig);
	const updateConfig = (): void => {};
	const service = new SettingsService(config, configPath);
	const app = createSettingsRoutes({
		config,
		directAiService: { updateConfig },
		directorService: { updateConfig },
		projectService: { updateConfig },
		runService: { updateConfig },
		settingsService: service,
	} as unknown as WebContext);
	const put = async (body: object) => {
		const response = await app.handle(
			new Request('http://localhost/api/v1/settings/config', {
				body: JSON.stringify({
					applicationRoots: [root],
					cli: 'native',
					ignoredFolders: ['node_modules'],
					reasoningEffort: 'low',
					...body,
				}),
				headers: { 'content-type': 'application/json' },
				method: 'PUT',
			}),
		);
		return { status: response.status, text: await response.text() };
	};
	return { put, service };
}

describe('the settings API and a provider key file', () => {
	test('reports the key as configured without showing it', async () => {
		const dto = await settings().service.getConfig();
		expect(dto.directAi.apiKeyConfigured).toBe(true);
		expect(dto.providers.zhipu?.apiKeyConfigured).toBe(true);
		expect(JSON.stringify(dto)).not.toContain(FILE_KEY);
	});

	test.each([
		{ providers: { zhipu: { apiKeyFile: 'C:/other/file.txt' } } },
		{ providers: { zhipu: { apiKeyFileBaseUrl: elsewhere } } },
		{ providers: { added: { apiKeyFile: null } } },
		{ directAi: { apiKeyFile: 'C:/other/file.txt', enabled: true, provider: 'zhipu' } },
	])('refuses a write that names one: %j', async (body) => {
		const before = await readFile(configPath, 'utf8');
		const reply = await settings().put(body);
		expect(reply.status).toBeGreaterThanOrEqual(400);
		expect(reply.text).toContain('accepted only from ~/.aidd/config.json');
		expect(await readFile(configPath, 'utf8')).toBe(before);
	});

	test('a save keeps the setting and never writes the key into the config', async () => {
		const { service } = settings();
		await service.updateConfig({
			applicationRoots: [root],
			cli: 'native',
			ignoredFolders: ['node_modules'],
			providers: { zhipu: { model: 'glm-5.3' } },
			reasoningEffort: 'low',
		});
		const saved = await readFile(configPath, 'utf8');
		expect(JSON.parse(saved)).toMatchObject({
			providers: { zhipu: { apiKeyFile: keyFile, model: 'glm-5.3' } },
		});
		expect(saved).not.toContain(FILE_KEY);
	});

	test('refuses a typed key beside a broken file, and says to fix the file', async () => {
		const broken = { zhipu: { apiKeyFile: join(root, 'missing.txt') } };
		await writeFile(configPath, JSON.stringify({ ...userConfig, providers: broken }));
		const reply = await settings().put({
			directAi: { enabled: true, provider: 'zhipu' },
			providers: { zhipu: { apiKey: 'made-up-typed-key' } },
		});
		expect(reply.status).toBeGreaterThanOrEqual(400);
		expect(reply.text).toContain('Fix or remove providers.zhipu.apiKeyFile');
		expect(reply.text).not.toContain('Add it under Settings');
	});

	test('a save that moves the endpoint leaves the provider without a key', async () => {
		const { config } = await settings().service.updateConfig({
			applicationRoots: [root],
			cli: 'native',
			ignoredFolders: ['node_modules'],
			providers: { zhipu: { baseUrl: elsewhere } },
			reasoningEffort: 'low',
		});
		expect(config.providers.zhipu?.apiKeyConfigured).toBe(false);
		expect(config.directAi.apiKeyConfigured).toBe(false);
	});
});

describe('the startup line for a provider without a key', () => {
	test('names the provider and both ways to supply one, once', () => {
		const config = resolved({ ...userConfig, providers: {} });
		expect(missingProviderKeyLines(config, {})).toEqual([
			'Provider "zhipu" has no API key. Set ZHIPU_API_KEY where the panel starts, ' +
				'or name a key file in providers.zhipu.apiKeyFile in ~/.aidd/config.json.',
		]);
	});

	test('is absent once either way supplies the key', () => {
		expect(missingProviderKeyLines(resolved(userConfig), {})).toEqual([]);
		const keyless = resolved({ ...userConfig, providers: {} });
		expect(missingProviderKeyLines(keyless, { ZHIPU_API_KEY: 'own' })).toEqual([]);
	});

	test('says why a named file gave no key, for a provider nothing else selects', () => {
		const missing = join(root, 'missing.txt');
		const config = resolved({ cli: 'codex', providers: { xai: { apiKeyFile: missing } } });
		const lines = missingProviderKeyLines(config, {});
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(`could not be read: ${missing} (ENOENT)`);
	});

	test('says when Direct AI alone goes to another endpoint', () => {
		const directAi = { ...userConfig.directAi, baseUrl: elsewhere };
		const lines = missingProviderKeyLines(resolved({ ...userConfig, directAi }), {});
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('is not used');
	});

	test('follows NATIVE_BASE_URL for the native run, which Direct AI ignores', () => {
		const env = { NATIVE_BASE_URL: elsewhere };
		const lines = missingProviderKeyLines(resolved(userConfig), env);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('is not used');
		const directOnly = resolved({ ...userConfig, cli: 'codex' });
		expect(missingProviderKeyLines(directOnly, env)).toEqual([]);
		const zhipu = { apiKeyFile: keyFile, apiKeyFileBaseUrl: elsewhere };
		const bound = resolved({ cli: 'native', providers: { zhipu } });
		expect(missingProviderKeyLines(bound, env)).toEqual([]);
	});

	test('follows NATIVE_PROVIDER for the native run', () => {
		const nativeOnly = resolved({ cli: 'native', providers: {} });
		const [line, ...rest] = missingProviderKeyLines(nativeOnly, { NATIVE_PROVIDER: 'xai' });
		expect(line).toContain('Provider "xai" has no API key. Set XAI_API_KEY');
		expect(rest).toEqual([]);
	});

	test('is absent when no provider needs a key', () => {
		expect(missingProviderKeyLines(resolved({ cli: 'codex' }), {})).toEqual([]);
		const local = resolved({ cli: 'native', defaultProvider: 'ollama' });
		expect(missingProviderKeyLines(local, {})).toEqual([]);
	});
});
