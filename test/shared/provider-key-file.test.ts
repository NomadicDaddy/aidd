import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
	OpenAICompatibleAgentClient,
	resolveDefaultNativeClientConfig,
	resolveProviderKey,
} from '../../shared/src/agent/client.ts';
import { resolveDirectAiCall } from '../../shared/src/agent/directAi.ts';
import { resolveMergedConfig } from '../../shared/src/config.ts';
import { disableAiCallLog } from '../../shared/src/lib/aiCallLog.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { buildExternalCliEnv } from '../../shared/src/subprocess-env.ts';
import { testTempRoot } from '../_helpers/temp.ts';

disableAiCallLog();

// remediation-20261221-panel-started-outside-its-launcher-has-no-provider-key: a panel started from
// a plain shell had no key, because only the launcher set the variable. Every key here is made up.
const root = join(testTempRoot, 'provider-key-file-tests');
const DEFAULT_URL = 'https://api.z.ai/api/paas/v4';
const FILE_KEY = 'made-up-file-key.0123456789';
const keyFile = join(root, 'key.txt');

beforeAll(async () => {
	await mkdir(root, { recursive: true });
	await writeFile(keyFile, `${FILE_KEY}\n`);
});

afterAll(async () => {
	await removeTempTree(root);
});

async function fileHolding(name: string, content: Buffer | string): Promise<string> {
	const path = join(root, name);
	await writeFile(path, content);
	return path;
}

function resolve(settings: Parameters<typeof resolveProviderKey>[1], env: NodeJS.ProcessEnv = {}) {
	return resolveProviderKey('zhipu', settings, DEFAULT_URL, env);
}

describe('a provider key from the file the user config names', () => {
	test('reaches Direct AI and the native client with no key in the environment', async () => {
		const providers = { zhipu: { apiKeyFile: keyFile } };
		const directAi = { enabled: true, provider: 'zhipu' };
		const direct = resolveDirectAiCall(
			resolveMergedConfig({ directAi, providers }),
			{ surface: 'directorCycle' },
			{},
		);
		expect(direct.config).toMatchObject({ apiKey: FILE_KEY, baseUrl: DEFAULT_URL });

		const native = await resolveDefaultNativeClientConfig({}, { providers });
		expect(native).toMatchObject({ config: { apiKey: FILE_KEY, baseUrl: DEFAULT_URL } });
	});

	test('gives way to the environment and wins over an inline key', () => {
		const settings = { apiKey: 'inline', apiKeyFile: keyFile };
		expect(resolve(settings, { ZHIPU_API_KEY: 'own' })).toEqual({ apiKey: 'own' });
		expect(resolve(settings, { NATIVE_API_KEY: 'any' })).toEqual({ apiKey: 'any' });
		expect(resolve(settings, { ZHIPU_API_KEY: '  ', XAI_API_KEY: 'other' })).toEqual({
			apiKey: FILE_KEY,
		});
		expect(resolve({ apiKey: 'inline' })).toEqual({ apiKey: 'inline' });
		expect(resolve(undefined).apiKey).toBeUndefined();
	});

	test('may carry a byte order mark and a CRLF ending', async () => {
		const apiKeyFile = await fileHolding('bom.txt', `\uFEFF${FILE_KEY}\r\n`);
		expect(resolve({ apiKeyFile })).toEqual({ apiKey: FILE_KEY });
	});

	test('is read at each call, so a rotated key is seen on the next one', async () => {
		const apiKeyFile = await fileHolding('rotated.txt', 'made-up-before');
		expect(resolve({ apiKeyFile }).apiKey).toBe('made-up-before');
		await writeFile(apiKeyFile, 'made-up-after');
		expect(resolve({ apiKeyFile }).apiKey).toBe('made-up-after');
	});

	test('a file that gives no key is a named problem, never the inline key or its contents', async () => {
		const cases: [string, string][] = [
			[join(root, 'missing.txt'), 'ENOENT'],
			[root, 'EISDIR'],
			['key.txt', 'not an absolute path'],
			[await fileHolding('empty.txt', ' \r\n'), 'the file is empty'],
			[await fileHolding('two.txt', 'made-up-one\nmade-up-two\n'), 'one key on one line'],
			[
				await fileHolding('utf16.txt', Buffer.from(FILE_KEY, 'utf16le')),
				'one key on one line',
			],
		];
		for (const [apiKeyFile, reason] of cases) {
			const { apiKey, problem } = resolve({ apiKey: 'inline', apiKeyFile });
			expect([apiKeyFile, apiKey]).toEqual([apiKeyFile, undefined]);
			expect(problem).toContain(
				`providers.zhipu.apiKeyFile is set and could not be read: ${apiKeyFile}`,
			);
			expect(problem).toContain(reason);
			expect(problem).not.toContain('made-up-one');
		}
	});
});

describe('the endpoint a file key is bound to', () => {
	const elsewhere = 'https://elsewhere.example/v1';

	test('is the provider default when none is named', () => {
		const settings = { apiKeyFile: keyFile };
		expect(resolveProviderKey('zhipu', settings, `${DEFAULT_URL}/`, {}).apiKey).toBe(FILE_KEY);
		const moved = resolveProviderKey('zhipu', settings, elsewhere, {});
		expect(moved.apiKey).toBeUndefined();
		expect(moved.problem).toContain('is not used');
	});

	test('is the address the request goes to, so only trailing slashes may differ', async () => {
		const bound = 'http://127.0.0.1:9/v1?tenant=a';
		const settings = { apiKeyFile: keyFile, apiKeyFileBaseUrl: bound };
		const keyFor = (baseUrl: string) =>
			resolveProviderKey('zhipu', settings, baseUrl, {}).apiKey;
		expect(keyFor('http://127.0.0.1:9/v1//?tenant=a#part')).toBe(FILE_KEY);
		for (const other of [
			'http://127.0.0.1:9/v1?tenant=b',
			'http://127.0.0.1:9/v1',
			'http://127.0.0.1:9/v2?tenant=a',
			'http://127.0.0.1:8/v1?tenant=a',
			'not a url',
		]) {
			expect([other, keyFor(other)]).toEqual([other, undefined]);
		}

		const sent: string[] = [];
		for (const baseUrl of [bound, 'http://127.0.0.1:9/v1//?tenant=a#part']) {
			const client = new OpenAICompatibleAgentClient({
				baseUrl,
				fetch: (input) => {
					sent.push(String(input));
					return Promise.resolve(new Response('{}', { status: 500 }));
				},
				model: 'made-up',
				provider: 'zhipu',
			});
			await client
				.complete({ cwd: root, prompt: 'hi' }, AbortSignal.timeout(5000))
				.catch(String);
		}
		const address = 'http://127.0.0.1:9/v1/chat/completions?tenant=a';
		expect(sent).toEqual([address, address]);
	});

	test('is the named one when there is one, and then the default gets no key', () => {
		const settings = { apiKeyFile: keyFile, apiKeyFileBaseUrl: elsewhere };
		expect(resolveProviderKey('zhipu', settings, elsewhere, {}).apiKey).toBe(FILE_KEY);
		expect(resolveProviderKey('zhipu', settings, DEFAULT_URL, {}).apiKey).toBeUndefined();
	});

	test('must be named for a provider that has no default', () => {
		const settings = { apiKeyFile: keyFile };
		const { apiKey, problem } = resolveProviderKey('custom', settings, elsewhere, {});
		expect(apiKey).toBeUndefined();
		expect(problem).toContain('providers.custom.apiKeyFileBaseUrl');
	});

	test('stops a call whose endpoint was changed by any other setting', async () => {
		const zhipu = { apiKeyFile: keyFile };
		const callWith = (directAiBaseUrl?: string, baseUrl?: string) => () =>
			resolveDirectAiCall(
				resolveMergedConfig({
					directAi: { baseUrl: directAiBaseUrl, enabled: true, provider: 'zhipu' },
					providers: { zhipu: { ...zhipu, baseUrl } },
				}),
				{ surface: 'directorChat' },
				{},
			);
		expect(callWith(elsewhere)).toThrow('is not used');
		expect(callWith(undefined, elsewhere)).toThrow('is not used');
		await expect(
			resolveDefaultNativeClientConfig(
				{ NATIVE_BASE_URL: elsewhere },
				{ providers: { zhipu } },
			),
		).rejects.toThrow('is not used');
	});
});

test('a broken key file is never answered with advice to add an inline key', async () => {
	const providers = { zhipu: { apiKey: 'inline', apiKeyFile: join(root, 'missing.txt') } };
	const native = await resolveDefaultNativeClientConfig({}, { providers }).catch(String);
	const config = resolveMergedConfig({
		directAi: { enabled: true, provider: 'zhipu' },
		providers,
	});
	let direct = '';
	try {
		resolveDirectAiCall(config, { surface: 'directorCycle' }, {});
	} catch (error) {
		direct = String(error);
	}
	for (const message of [String(native), direct]) {
		expect(message).toContain('Fix or remove providers.zhipu.apiKeyFile');
		expect(message).toContain('or set ZHIPU_API_KEY');
		expect(message).not.toMatch(/providers\.zhipu\.apiKey\b(?!File)/);
	}
});

test('a file key reaches no external coding CLI', () => {
	const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' };
	expect(resolve({ apiKeyFile: keyFile }, env).apiKey).toBe(FILE_KEY);
	expect(env).toEqual({ PATH: '/usr/bin' });
	for (const backend of ['claude-code', 'codex', 'grok', 'opencode'] as const) {
		expect(JSON.stringify(buildExternalCliEnv(backend, {}, env))).not.toContain(FILE_KEY);
	}
});
