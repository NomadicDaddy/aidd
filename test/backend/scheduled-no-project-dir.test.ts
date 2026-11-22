import { mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import type { AuditService } from '../../backend/src/services/auditService.ts';
import type { DirectiveLaunchService } from '../../backend/src/services/directiveLaunchService.ts';
import type { PipelineService } from '../../backend/src/services/pipelineService.ts';
import type { ScheduledTaskTarget } from 'aidd-shared/contracts/scheduled-tasks';

import type { SkillLaunchService } from '../../backend/src/services/skillLaunchService.ts';

import { canonicalProjectPath } from '../../backend/src/paths.ts';
import { ProjectService } from '../../backend/src/services/projectService.ts';
import { ScheduledTaskDispatcher } from '../../backend/src/services/scheduled/dispatch.ts';
import { scheduledNoProjectPath } from '../../backend/src/services/scheduled/noProjectDir.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// remediation-20261122-no-project-scheduled-task-refused-at-the-root: a scheduled task with no
// project used to launch at the applications root, which the bare-root guard refuses once the root
// has no .aidd (Phillip deleted the stray one, #61520), so the daily digest and log review failed at
// dispatch. It now works in aidd's own directory under web.dataDir, recognised by that exact path.

function webConfig(roots: string[], dataDir: string) {
	return {
		allowRemote: false,
		allowedOrigins: [],
		allowedRoots: roots,
		autoChainLimit: 3,
		autoChainRuns: false,
		dataDir,
		hostname: '127.0.0.1',
		ignoredFolders: ['.git', 'node_modules'],
		maxConcurrentRuns: 2,
		maxConcurrentRunsPerProject: 2,
		port: 3210,
		showSpernakitProject: false,
		spernakitFleetManifest: null,
		spernakitInitScript: null,
		spernakitTemplateRef: null,
		spernakitTemplateRepo: 'NomadicDaddy/spernakit',
		templates: [],
		traceDataMovement: false,
		useWorktrees: false,
	};
}

async function exists(path: string): Promise<boolean> {
	return stat(path).then(
		() => true,
		() => false,
	);
}

/**
 * A fleet root holding one project and no .aidd of its own, and an aidd data directory outside it:
 * the narrower configuration resolve.ts allows, where web.allowedRoots leaves out aidd's tree.
 */
async function fixture(): Promise<{
	dataDir: string;
	project: string;
	root: string;
	temp: string;
}> {
	const temp = await testTempDir('aidd-no-project-');
	const root = join(temp, 'fleet');
	const project = join(root, 'app');
	await mkdir(join(project, '.aidd'), { recursive: true });
	const dataDir = join(temp, 'aidd-data');
	await mkdir(dataDir, { recursive: true });
	return { dataDir, project, root, temp };
}

describe('the no-project directory in resolveProjectPath', () => {
	test('accepts the scheduler directory, outside every root, and creates it', async () => {
		const { dataDir, root, temp } = await fixture();
		try {
			const service = new ProjectService(webConfig([root], dataDir));
			const own = scheduledNoProjectPath(dataDir);
			expect(await service.resolveProjectPath(own)).toBe(canonicalProjectPath(own));
			expect(await exists(own)).toBe(true);
			expect(await exists(join(root, '.aidd'))).toBe(false);
		} finally {
			await removeTempTree(temp);
		}
	});

	test('still checks every other path', async () => {
		const { dataDir, project, root, temp } = await fixture();
		try {
			const service = new ProjectService(webConfig([root], dataDir));
			await expect(service.resolveProjectPath(root)).rejects.toThrow(
				'is a configured project root, not a project',
			);
			// Beside the scheduler's directory and inside it: neither is the directory itself.
			await expect(service.resolveProjectPath(join(dataDir, 'director'))).rejects.toThrow();
			await expect(
				service.resolveProjectPath(join(scheduledNoProjectPath(dataDir), 'nested')),
			).rejects.toThrow();
			expect(await service.resolveProjectPath(project)).toBe(canonicalProjectPath(project));
		} finally {
			await removeTempTree(temp);
		}
	});
});

describe('a scheduled task with no project', () => {
	const targets: { name: string; target: ScheduledTaskTarget }[] = [
		{
			name: 'directive',
			target: {
				executionIntent: 'apply-changes',
				prompt: 'Write the digest.',
				type: 'directive',
			},
		},
		{
			name: 'skill',
			target: { args: '', executionIntent: 'apply-changes', skillId: 'diary', type: 'skill' },
		},
		{
			name: 'recipe',
			target: { applyChanges: true, parameters: {}, recipeId: 'log-review', type: 'recipe' },
		},
	];

	// Each launch service resolves its projectDir through ProjectService.resolveProjectPath before
	// it launches anything, so the stubs do exactly that; the getter is ScheduledTaskService's.
	function dispatcher(service: ProjectService, dataDir: string, launched: string[]) {
		const launch = async (input: { projectDir: string }) => {
			launched.push(await service.resolveProjectPath(input.projectDir));
			return { id: 'launched', status: 'queued' };
		};
		return new ScheduledTaskDispatcher(
			{} as unknown as AuditService,
			{ launchRecipe: launch } as unknown as PipelineService,
			{ launchSkill: launch } as unknown as SkillLaunchService,
			{ launchDirective: launch } as unknown as DirectiveLaunchService,
			() => scheduledNoProjectPath(dataDir),
		);
	}

	for (const { name, target } of targets) {
		test(`launches a ${name} in the no-project directory, never at the root`, async () => {
			const { dataDir, project, root, temp } = await fixture();
			try {
				const service = new ProjectService(webConfig([root], dataDir));
				const launched: string[] = [];
				const result = await dispatcher(service, dataDir, launched).dispatch({
					executionId: 'execution',
					// A project a scope-none task names is ignored: it runs once, in its own directory.
					projectPaths: [project],
					scope: 'none',
					target,
					trigger: 'scheduled',
				});
				expect(result.errors).toEqual([]);
				expect(launched).toEqual([canonicalProjectPath(scheduledNoProjectPath(dataDir))]);
				expect(await exists(join(root, '.aidd'))).toBe(false);
			} finally {
				await removeTempTree(temp);
			}
		});
	}
});
