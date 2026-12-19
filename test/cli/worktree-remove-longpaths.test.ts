import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { WorktreePlan } from 'aidd-shared/plan/types';

import { createRunWorktree } from '../../cli/src/orchestrator/run/worktree-manager.ts';
import { removeRunWorktree } from '../../cli/src/orchestrator/run/worktree-removal.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { makeProject } from './_helpers/run-close-fixture.ts';

// Every `git worktree remove` aidd runs passes core.longpaths=true. Without it, git on Windows
// deletes part of a checkout holding a path over 260 characters and stops with "Filename too long"
// (keep.md run 13). No git config on the machine sets it, so aidd must.

const roots: string[] = [];
afterAll(async () => {
	for (const root of roots) await removeTempTree(root);
});

const repoRoot = join(import.meta.dir, '..', '..');
const sourceDirs = ['cli/src', 'backend/src', 'shared/src', 'scripts'];
const allowed = 'shared/src/lib/git-worktree-remove.ts';

/** Each `worktree remove` call in `text`: separate git arguments in code, and the command line in
 * a shell script, which passes `-c core.longpaths=true` before `worktree`. */
function removeCalls(text: string, shell: boolean): string[] {
	const pattern = shell
		? /^(?!.*core\.longpaths=true).*\bgit\b.*\bworktree\s+remove\b.*$/gm
		: /(['"`])worktree\1\s*,\s*(['"`])remove\2/g;
	return [...text.matchAll(pattern)].map((match) => match[0]);
}

async function sourceFiles(): Promise<string[]> {
	const files: string[] = [];
	for (const dir of sourceDirs) {
		const entries = await readdir(join(repoRoot, dir), {
			recursive: true,
			withFileTypes: true,
		});
		for (const entry of entries) {
			if (!entry.isFile() || !/\.(ts|tsx|js|mjs|sh|ps1)$/.test(entry.name)) continue;
			files.push(
				join(entry.parentPath, entry.name)
					.slice(repoRoot.length + 1)
					.replaceAll('\\', '/'),
			);
		}
	}
	return files;
}

describe('git worktree remove always passes core.longpaths', () => {
	test('the guard finds both spellings of the call (red control)', () => {
		expect(
			removeCalls(`git(dir, ['worktree', 'remove', '--force', path])`, false),
		).toHaveLength(1);
		expect(removeCalls(`git(dir, [...worktreeRemoveArgs, path])`, false)).toHaveLength(0);
		expect(removeCalls('git -C "$repo" worktree remove --force "$dir"', true)).toHaveLength(1);
		expect(
			removeCalls('git -C "$repo" -c core.longpaths=true worktree remove "$dir"', true),
		).toHaveLength(0);
	});

	test('no source file but the shared arguments spells the call itself', async () => {
		const files = await sourceFiles();
		expect(files).toContain(allowed);
		const offenders: string[] = [];
		for (const file of files) {
			if (file === allowed) continue;
			const text = await readFile(join(repoRoot, file), 'utf8');
			const shell = /\.(sh|ps1)$/.test(file);
			// Comments may name the command; only code calls it.
			const code = shell
				? text.replace(/^\s*#.*$/gm, '')
				: text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
			for (const call of removeCalls(code, shell)) offenders.push(`${file}: ${call}`);
		}
		expect(offenders).toEqual([]);
	});

	test('a run worktree holding a path over 260 characters is removed whole', async () => {
		const root = await testTempDir('longpath-remove');
		roots.push(root);
		const { projectDir } = await makeProject(root);
		// An ignored dependency tree, as a run's install leaves: teardown keeps no work for it.
		await appendFile(join(projectDir, '.git', 'info', 'exclude'), 'node_modules/\n');
		const worktree = (await createRunWorktree(projectDir, 'run1', {
			baseDir: join(root, 'wt'),
		})) as WorktreePlan;
		let deep = join(worktree.dir, 'node_modules');
		while (deep.length < 300) deep = join(deep, 'a-long-dependency-folder-name');
		await mkdir(deep, { recursive: true });
		await writeFile(join(deep, 'index.js'), 'module.exports = 1;\n');
		expect(join(deep, 'index.js').length).toBeGreaterThan(260);

		const teardown = await removeRunWorktree(projectDir, worktree);

		expect(teardown).toEqual({ kind: 'removed' });
		expect(existsSync(worktree.dir)).toBe(false);
	});
});
