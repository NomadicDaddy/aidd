import { describe, expect, test } from 'bun:test';
import type { Dirent } from 'node:fs';

import { Glob } from 'bun';
import { join } from 'node:path';
import { globWorkspace } from 'aidd-shared/agent/tools/glob-search';
import { walkGlob } from 'aidd-shared/agent/tools/glob-walk';

import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// The glob tool walks folders itself (glob-walk.ts), so it has to keep finding what Bun's
// scan({ dot: false }) found, on a tree with no links, where the two must agree exactly
// (Morticia #55570): a leading ./ (M2), and scan's dot rule (L1), under which a dot folder is never
// entered and a dot file matches only a pattern part that names a dot.

const FILES = [
	'README.md',
	'.env',
	'src/a.ts',
	'src/deep/b.ts',
	'src/.hidden.ts',
	'.hidden/sub/.env',
	'.hidden/inner.ts',
	'.hidden/a.txt',
	'a/.hidden2/d.txt',
	'.github/workflows/ci.yml',
	'pkg/.github/workflows/release.yml',
	'.git/config',
	'frontend/x.tsx',
	'frontend/y.css',
];

const PATTERNS = [
	'**/*.ts',
	'src/**/*',
	'./src/*',
	'./frontend/*',
	'./**/*.ts',
	'*.md',
	'**/*',
	'**/.env',
	'.env',
	'.hidden/**/*',
	'**/*.zzz',
	'.hid*/*',
	'.hid*/**/*',
	'**/.*',
	'.*',
	'.git/*',
	'**/.hid*/*',
	'**/.github/**/*.yml',
	'**/.github/workflows/*.yml',
];

async function withTree(run: (workspace: string) => Promise<void>): Promise<void> {
	const workspace = await testTempDir('aidd-glob-parity-');
	try {
		await Promise.all(FILES.map((file) => Bun.write(join(workspace, file), 'x')));
		await run(workspace);
	} finally {
		await removeTempTree(workspace).catch(() => {});
	}
}

async function scanned(pattern: string, workspace: string): Promise<string[]> {
	const found: string[] = [];
	for await (const file of new Glob(pattern).scan({ cwd: workspace, dot: false })) {
		found.push(file.replaceAll('\\', '/'));
	}
	return found.sort();
}

async function walked(pattern: string, workspace: string): Promise<string[]> {
	const walk = await walkGlob(
		{ cap: 500, dir: workspace, pattern, searchRel: '.', workspace },
		new Promise(() => {}),
	);
	return walk.matches.map((file) => file.replaceAll('\\', '/')).sort();
}

describe('the glob walk finds what Bun scan finds', () => {
	for (const pattern of PATTERNS) {
		test(`'${pattern}'`, async () => {
			await withTree(async (workspace) => {
				expect(await walked(pattern, workspace)).toEqual(await scanned(pattern, workspace));
			});
		});
	}

	test('a leading ./ finds files, and keeps it on each, as scan did', async () => {
		await withTree(async (workspace) => {
			const result = await globWorkspace({ pattern: './frontend/*' }, workspace);
			expect(result.replaceAll('\\', '/').split('\n').sort()).toEqual([
				'./frontend/x.tsx',
				'./frontend/y.css',
			]);
		});
	});

	test('naming .env opens no dot folder', async () => {
		await withTree(async (workspace) => {
			expect(await walked('**/.env', workspace)).toEqual(['.env']);
		});
	});

	test('a real path that cannot be read is counted, not passed over', async () => {
		await withTree(async (workspace) => {
			let calls = 0;
			const denied = Object.assign(new Error('permission denied'), { code: 'EACCES' });
			const walk = await walkGlob(
				{ cap: 500, dir: workspace, pattern: '**/*.ts', searchRel: '.', workspace },
				new Promise(() => {}),
				{
					realpath: async (path) => {
						calls += 1;
						if (calls === 2) throw denied;
						return await Bun.file(path)
							.exists()
							.then(() => path);
					},
				},
			);
			expect(walk.unreadable).toBe(1);
		});
	});

	test("a link whose target can't be read is counted, not passed over", async () => {
		await withTree(async (workspace) => {
			// stat runs only for a link entry, so the listing offers one (Roger, mail 85f5e261).
			const denied = Object.assign(new Error('permission denied'), { code: 'EACCES' });
			const link = {
				isDirectory: () => false,
				isFile: () => false,
				isSymbolicLink: () => true,
				name: 'link.ts',
			} as unknown as Dirent;
			const walk = await walkGlob(
				{ cap: 500, dir: workspace, pattern: '*.ts', searchRel: '.', workspace },
				new Promise(() => {}),
				{
					read: async () => await Promise.resolve([link]),
					stat: async () => await Promise.reject(denied),
				},
			);
			expect(walk.unreadable).toBe(1);
			expect(walk.matches).toEqual([]);
		});
	});
});
