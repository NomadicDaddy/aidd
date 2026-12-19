import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { BackendName } from '../../shared/src/plan/types.ts';

import { backendNames } from '../../shared/src/plan/types.ts';
import { buildExternalCliEnv } from '../../shared/src/subprocess-env.ts';

const repoRoot = join(import.meta.dir, '..', '..');

// remediation-20261217-external-clis-get-other-providers-keys: every external CLI used to get both
// OPENAI_API_KEY and XAI_API_KEY, because Codex reads the first and Grok the second, so a Claude
// Code agent could print either from its own shell.
const PROVIDER_KEYS = ['NATIVE_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY', 'ZHIPU_API_KEY'];

const SOURCE = {
	ANTHROPIC_API_KEY: 'anthropic',
	NATIVE_API_KEY: 'native',
	OPENAI_API_KEY: 'openai',
	PATH: '/usr/bin',
	UNLISTED: 'dropped',
	XAI_API_KEY: 'xai',
	ZHIPU_API_KEY: 'zhipu',
};

/** The provider keys each backend's CLI is given; every backend not named here gets none. */
const EXPECTED: Partial<Record<BackendName, string[]>> = {
	codex: ['OPENAI_API_KEY'],
	grok: ['XAI_API_KEY'],
};

function providerKeysIn(env: Record<string, string>): string[] {
	return PROVIDER_KEYS.filter((key) => key in env);
}

describe('the provider keys an external coding CLI is given', () => {
	for (const backend of backendNames) {
		test(`${backend} gets exactly ${JSON.stringify(EXPECTED[backend] ?? [])}`, () => {
			const env = buildExternalCliEnv(backend, { AIDD_AGENT: '1' }, SOURCE);

			expect(providerKeysIn(env)).toEqual(EXPECTED[backend] ?? []);
			expect(env.ANTHROPIC_API_KEY).toBe('anthropic');
			expect(env.PATH).toBe('/usr/bin');
			expect(env.AIDD_AGENT).toBe('1');
			expect('UNLISTED' in env).toBe(false);
		});
	}

	test('Claude Code gets neither key, whatever the source holds', () => {
		const env = buildExternalCliEnv('claude-code', {}, SOURCE);

		expect(env.OPENAI_API_KEY).toBeUndefined();
		expect(env.XAI_API_KEY).toBeUndefined();
	});

	// Roger #107306, Morticia #107308: the rule holds on the environment handed to spawn, so a
	// command's own `env` override cannot carry a foreign key, in either case.
	test('a foreign key passed as an override is dropped, in either case', () => {
		const env = buildExternalCliEnv(
			'claude-code',
			{ openai_api_key: 'lower', SHELL: '/usr/bin/bash', XAI_API_KEY: 'upper' },
			{ PATH: '/usr/bin' },
		);

		expect(env).toEqual({ PATH: '/usr/bin', SHELL: '/usr/bin/bash' });
	});

	test("the backend's own key passed as an override is kept, and a foreign one dropped", () => {
		const env = buildExternalCliEnv(
			'codex',
			{ openai_api_key: 'own', SHELL: '/usr/bin/bash', Xai_Api_Key: 'foreign' },
			{ PATH: '/usr/bin' },
		);

		expect(env).toEqual({ openai_api_key: 'own', PATH: '/usr/bin', SHELL: '/usr/bin/bash' });
	});

	test('the key is chosen by the backend being started, which the process runner passes', async () => {
		const runner = await readFile(join(repoRoot, 'shared/src/backends/process.ts'), 'utf8');

		expect(runner).toContain('env: buildExternalCliEnv(options.backend, {');
	});
});
