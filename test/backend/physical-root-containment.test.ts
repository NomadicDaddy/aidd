import { mkdir, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { assertAllowedPath, encodeProjectId } from '../../backend/src/paths.ts';
import { ProjectService } from '../../backend/src/services/projectService.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// assertAllowedPath checked only the spelling of a path. A junction inside an allowed root can
// lead anywhere, and an encoded project id naming one resolved to outside metadata. A path is
// now accepted only when it stays inside a root where the filesystem actually leads.

function config(root: string) {
	return {
		allowRemote: false,
		allowedOrigins: [],
		allowedRoots: [root],
		autoChainLimit: 3,
		autoChainRuns: false,
		dataDir: resolve(process.cwd(), 'data'),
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

interface Fixture {
	base: string;
	outside: string;
	root: string;
}

/** A root holding an ordinary project, an in-root link to it, and a link to an outside project. */
async function withFixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
	const base = await testTempDir('aidd-physical-root-');
	const root = join(base, 'root');
	const outside = join(base, 'outside-project');
	try {
		await mkdir(join(root, 'project', '.aidd'), { recursive: true });
		await mkdir(join(outside, '.aidd'), { recursive: true });
		await symlink(outside, join(root, 'escape'), 'junction');
		await symlink(join(root, 'project'), join(root, 'inner'), 'junction');
		await run({ base, outside, root });
	} finally {
		await removeTempTree(base);
	}
}

describe('allowed paths are judged where they physically lead', () => {
	test('a path through an escaping junction is refused, here and below it', async () => {
		await withFixture(async ({ root }) => {
			for (const path of [join(root, 'escape'), join(root, 'escape', 'not-yet', 'file')]) {
				expect(() => assertAllowedPath([root], path)).toThrow('through a link');
			}
		});
	});

	test('ordinary paths, in-root links and new paths are still accepted as spelled', async () => {
		await withFixture(async ({ root }) => {
			for (const path of [
				join(root, 'project'),
				join(root, 'inner'),
				join(root, 'project', 'new-folder', 'file'),
			]) {
				expect(assertAllowedPath([root], path)).toBe(resolve(path));
			}
		});
	});

	test('an allowed root that is itself a link still admits its own projects', async () => {
		await withFixture(async ({ base, root }) => {
			const linkedRoot = join(base, 'linked-root');
			await symlink(root, linkedRoot, 'junction');
			expect(assertAllowedPath([linkedRoot], join(linkedRoot, 'project'))).toBe(
				resolve(linkedRoot, 'project'),
			);
		});
	});

	test('an encoded project id through an escaping junction does not resolve', async () => {
		await withFixture(async ({ outside, root }) => {
			const service = new ProjectService(config(root));
			await expect(
				service.resolveDiscoveredProject(encodeProjectId(join(root, 'escape'))),
			).rejects.toThrow();
			const accepted = await service.resolveDiscoveredProject(
				encodeProjectId(join(root, 'project')),
			);
			expect(accepted.toLowerCase()).toBe(join(root, 'project').toLowerCase());
			expect(accepted.toLowerCase()).not.toContain(outside.toLowerCase());
		});
	});
});
