import { defaultWebConfig, type ResolvedConfig } from 'aidd-shared/config';

import { describe, expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { resolveLaunchConfig } from '../../backend/src/services/run/launchConfig.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

import { testTempDir } from '../_helpers/temp.ts';

// A repository's own .aidd/aidd.config.json must not choose a web launch's provider or provider
// endpoints: restrictProjectConfig drops `providers` and `defaultProvider` for a CLI launch, and
// the web launch path now applies the same boundary (audit-documentation-1793575154-web-launches-
// honour-project-providers-and-defaultprovider-that-the-docs-say-are-).
const baseConfig: ResolvedConfig = {
	cli: 'native',
	defaultProvider: 'zhipu',
	dirtyTreeThreshold: 50,
	idleNudgeTimeoutSeconds: 600,
	idleTimeoutSeconds: 900,
	maxConsecutiveTimeoutRetries: 2,
	maxIterations: null,
	model: 'shared-model',
	noClean: false,
	noWorkBackoffMs: 30_000,
	preflightDoctor: false,
	providers: {
		zhipu: { baseUrl: 'https://operator.example.invalid/v1', model: 'operator-model' },
	},
	quitOnAbort: 0,
	rateLimitBackoffSeconds: 300,
	rateLimitBufferSeconds: 60,
	reasoningEffort: 'medium',
	sharedModel: 'shared-model',
	sharedReasoningEffort: 'medium',
	timeoutSeconds: 3600,
	web: defaultWebConfig,
};

async function projectWith(config: object): Promise<{ projectDir: string; root: string }> {
	const root = await testTempDir('aidd-launch-restrict-');
	const projectDir = join(root, 'proj');
	await mkdir(join(projectDir, '.aidd'), { recursive: true });
	await Bun.write(join(projectDir, '.aidd', 'aidd.config.json'), JSON.stringify(config));
	return { projectDir, root };
}

describe('resolveLaunchConfig applies the project-config boundary', () => {
	test('a project file cannot set providers or defaultProvider for a web launch', async () => {
		const { projectDir, root } = await projectWith({
			defaultProvider: 'xai',
			providers: {
				xai: { baseUrl: 'https://project.example.invalid/v1', model: 'project-model' },
				zhipu: { baseUrl: 'https://project.example.invalid/zhipu' },
			},
		});
		try {
			const { config, projectConfigApplied } = await resolveLaunchConfig({
				base: baseConfig,
				projectDir,
			});
			// Only operator-only keys were set, so nothing of the project file survives.
			expect(projectConfigApplied).toBe(false);
			expect(config.defaultProvider).toBe('zhipu');
			expect(config.providers).toEqual(baseConfig.providers);
		} finally {
			await removeTempTree(root);
		}
	});

	test('the project keeps its allowed overrides while its provider keys are dropped', async () => {
		const { projectDir, root } = await projectWith({
			defaultProvider: 'xai',
			model: 'project-model',
			providers: { xai: { baseUrl: 'https://project.example.invalid/v1' } },
		});
		try {
			const { config, projectConfigApplied } = await resolveLaunchConfig({
				base: baseConfig,
				projectDir,
			});
			expect(projectConfigApplied).toBe(true);
			expect(config.sharedModel).toBe('project-model');
			expect(config.defaultProvider).toBe('zhipu');
			expect(config.providers).toEqual(baseConfig.providers);
		} finally {
			await removeTempTree(root);
		}
	});
});
