import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Feature } from 'aidd-shared/metadata/features';
import type { Roadmap } from 'aidd-shared/metadata/roadmap';
import { FileAiddStore } from 'aidd-shared/metadata/store';

import type { RunLaunchRequest } from '../../backend/src/types.ts';

import {
	evaluatePersistedProjectImplementationState,
	startProjectImplementation,
} from '../../backend/src/services/project/implementation.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

/**
 * The caller's environment with every GIT_* variable removed, so a GIT_DIR, GIT_WORK_TREE or
 * GIT_INDEX_FILE exported by a hook or a shell cannot point the fixture's git at another
 * repository or index.
 */
function fixtureGitEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value === undefined || key.toUpperCase().startsWith('GIT_')) continue;
		env[key] = value;
	}
	return {
		...env,
		GIT_AUTHOR_EMAIL: 'aidd-test@example.invalid',
		GIT_AUTHOR_NAME: 'aidd Test',
		GIT_COMMITTER_EMAIL: 'aidd-test@example.invalid',
		GIT_COMMITTER_NAME: 'aidd Test',
	};
}

async function gitOutput(projectDir: string, args: string[]): Promise<string> {
	const child = Bun.spawn(['git', ...args], {
		cwd: projectDir,
		env: fixtureGitEnv(),
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	const [code, stdout, stderr] = await Promise.all([
		child.exited,
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	if (code !== 0) throw new Error(`git ${args.join(' ')} exited ${code}: ${stderr}`);
	return stdout.trim();
}

async function runGit(projectDir: string, args: string[]): Promise<void> {
	await gitOutput(projectDir, args);
}

const features: Feature[] = [
	{
		directory: 'foundation',
		id: 'foundation',
		passes: false,
		priority: 1,
		status: 'backlog',
		title: 'Foundation',
	},
	{
		directory: 'later-feature',
		id: 'later-feature',
		passes: false,
		priority: 2,
		status: 'waiting_approval',
		title: 'Later feature',
	},
];

const roadmap: Roadmap = {
	features: {
		foundation: { milestone: 'MVP' },
		'later-feature': { milestone: 'v1.0' },
	},
	milestones: { MVP: { priority: 1 }, 'v1.0': { priority: 2 } },
};

/**
 * Runs a case against a temporary project holding the blueprint, committed on a clean tree: the
 * shape a coding-ready project has on disk, which the persisted readiness check requires.
 */
async function withBlueprintProject(run: (projectDir: string) => Promise<void>): Promise<void> {
	const projectDir = await testTempDir('aidd-project-implementation-');
	const store = new FileAiddStore(projectDir);
	try {
		await mkdir(join(projectDir, '.aidd'), { recursive: true });
		await writeFile(join(projectDir, '.aidd', 'spec.md'), '# Spec\n');
		await writeFile(join(projectDir, '.aidd', 'CHANGELOG.md'), '# Changelog\n');
		for (const feature of features) await store.writeFeature(feature);
		await store.writeRoadmap(roadmap);
		await runGit(projectDir, ['init']);
		await runGit(projectDir, ['add', '.']);
		await runGit(projectDir, ['commit', '-m', 'chore: commit blueprint']);
		await run(projectDir);
	} finally {
		await removeTempTree(projectDir);
	}
}

describe('project implementation readiness', () => {
	test('identifies a valid persisted blueprint and its first runnable MVP feature', async () => {
		await withBlueprintProject(async (projectDir) => {
			const state = await evaluatePersistedProjectImplementationState(
				projectDir,
				'coding',
				features,
				roadmap,
			);

			expect(state.state).toBe('blueprint_ready');
			expect(state.blueprintReady).toBe(true);
			expect(state.firstFeature?.directory).toBe('foundation');
		});
	});

	test('treats template-owned records as the scaffolded shell, not product work', async () => {
		await withBlueprintProject(async (projectDir) => {
			const state = await evaluatePersistedProjectImplementationState(
				projectDir,
				'coding',
				[
					{
						directory: 'shell-feature',
						id: 'shell-feature',
						passes: true,
						priority: 1,
						spernakit_version: '3.43.0',
						status: 'completed',
						title: 'Shell feature',
					},
					...features,
				],
				{
					...roadmap,
					features: { ...roadmap.features, 'shell-feature': { milestone: 'MVP' } },
				},
			);

			expect(state.state).toBe('blueprint_ready');
			expect(state.firstFeature?.directory).toBe('foundation');
		});
	});

	test('blocks a blueprint whose post-MVP status is implementation-ready', async () => {
		await withBlueprintProject(async (projectDir) => {
			const state = await evaluatePersistedProjectImplementationState(
				projectDir,
				'coding',
				features.map((feature) =>
					feature.id === 'later-feature' ? { ...feature, status: 'backlog' } : feature,
				),
				roadmap,
			);

			expect(state.state).toBe('blocked');
			expect(state.reason).toContain('post-MVP');
		});
	});

	test('starts only the identified first feature from a coding-ready blueprint', async () => {
		await withBlueprintProject(async (projectDir) => {
			const calls: RunLaunchRequest[] = [];
			const result = await startProjectImplementation(projectDir, {}, async (request) => {
				calls.push(request);
				return { id: 'run-first-feature' };
			});

			expect(result.runId).toBe('run-first-feature');
			expect(calls).toEqual([{ feature: 'foundation', mode: 'coding', projectDir }]);
		});
	});
});

describe('blueprint project fixture', () => {
	const locationVariables = ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE'] as const;

	test('builds its own repository when the caller exports git location variables', async () => {
		const sentinel = await testTempDir('aidd-project-implementation-sentinel-');
		const saved = locationVariables.map((name) => [name, process.env[name]] as const);
		try {
			await runGit(sentinel, ['init']);
			await writeFile(join(sentinel, 'README.md'), 'calling repository\n');
			await runGit(sentinel, ['add', '.']);
			await runGit(sentinel, ['commit', '-m', 'chore: sentinel']);
			const sentinelHead = await gitOutput(sentinel, ['rev-parse', 'HEAD']);
			const sentinelIndex = await readFile(join(sentinel, '.git', 'index'));

			process.env.GIT_DIR = join(sentinel, '.git');
			process.env.GIT_INDEX_FILE = join(sentinel, '.git', 'index');
			process.env.GIT_WORK_TREE = sentinel;
			await withBlueprintProject(async (projectDir) => {
				expect(await gitOutput(projectDir, ['rev-parse', 'HEAD'])).not.toBe(sentinelHead);
				expect(await gitOutput(projectDir, ['ls-files'])).toContain('.aidd/spec.md');
			});

			for (const name of locationVariables) delete process.env[name];
			expect(await gitOutput(sentinel, ['rev-parse', 'HEAD'])).toBe(sentinelHead);
			expect(await readFile(join(sentinel, '.git', 'index'))).toEqual(sentinelIndex);
		} finally {
			for (const [name, value] of saved) {
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			}
			await removeTempTree(sentinel);
		}
	});
});
