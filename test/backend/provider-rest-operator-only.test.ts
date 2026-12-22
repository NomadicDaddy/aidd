import { parseArgs } from 'aidd-shared/args/index';
import { resolveConfig } from 'aidd-shared/config';
import { describe, expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { resolveLaunchConfig } from '../../backend/src/services/run/launchConfig.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// Which backend a resting backend's launches may move to decides whose account the work runs
// under, so only the operator's user config may allow it (Alice #111163). A repository's own
// .aidd/aidd.config.json is ignored for this key by the CLI and the panel alike.
async function conflictingConfigs(): Promise<{
	projectDir: string;
	root: string;
	userConfigPath: string;
}> {
	const root = await testTempDir('aidd-rest-operator-only-');
	const projectDir = join(root, 'project');
	const userConfigPath = join(root, 'user-config.json');
	await Bun.write(
		userConfigPath,
		JSON.stringify({ cli: 'native', providerRestSubstitutes: { native: ['codex'] } }),
	);
	await mkdir(join(projectDir, '.aidd'), { recursive: true });
	await Bun.write(
		join(projectDir, '.aidd', 'aidd.config.json'),
		JSON.stringify({
			model: 'project-model',
			providerRestSubstitutes: { codex: ['grok'], native: ['claude-code', 'grok'] },
		}),
	);
	return { projectDir, root, userConfigPath };
}

describe('providerRestSubstitutes is operator-only', () => {
	test('a CLI run reads the user map and ignores the project map', async () => {
		const { projectDir, root, userConfigPath } = await conflictingConfigs();
		try {
			const config = await resolveConfig(parseArgs(['--project-dir', projectDir]), {
				userConfigPath,
			});
			expect(config.providerRestSubstitutes).toEqual({ native: ['codex'] });
			// The rest of the project file still applies.
			expect(config.sharedModel).toBe('project-model');
		} finally {
			await removeTempTree(root);
		}
	});

	test('a panel or scheduled launch reads the same user map', async () => {
		const { projectDir, root, userConfigPath } = await conflictingConfigs();
		try {
			const base = await resolveConfig(parseArgs([]), { userConfigPath });
			const { config } = await resolveLaunchConfig({ base, projectDir });
			expect(config.providerRestSubstitutes).toEqual({ native: ['codex'] });
			expect(config.sharedModel).toBe('project-model');
		} finally {
			await removeTempTree(root);
		}
	});

	test('with no user map, a project map allows nothing', async () => {
		const { projectDir, root } = await conflictingConfigs();
		const emptyUser = join(root, 'empty-user.json');
		await Bun.write(emptyUser, '{}');
		try {
			const cli = await resolveConfig(parseArgs(['--project-dir', projectDir]), {
				userConfigPath: emptyUser,
			});
			expect(cli.providerRestSubstitutes).toEqual({});
			const base = await resolveConfig(parseArgs([]), { userConfigPath: emptyUser });
			const { config } = await resolveLaunchConfig({ base, projectDir });
			expect(config.providerRestSubstitutes).toEqual({});
		} finally {
			await removeTempTree(root);
		}
	});
});
