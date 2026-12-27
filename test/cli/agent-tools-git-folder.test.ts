import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isGitFolderName } from 'aidd-shared/agent/tools/git-folder';
import { executeTool } from 'aidd-shared/agent/tools/index';

import { testTempDir } from '../_helpers/temp.ts';

// file-tools-refuse-the-own-git-folder: write_file and edit_file refuse the Git folder of the
// repository they work in, however the path is spelled.
const REFUSED = "is inside a repository's .git folder";
const WINDOWS = process.platform === 'win32';

function git(cwd: string, ...args: string[]): string {
	const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
	expect(result.status, `git ${args.join(' ')}: ${result.stderr}`).toBe(0);
	return result.stdout.trim();
}

async function repository(): Promise<string> {
	const repo = await testTempDir('aidd-git-folder-');
	git(repo, 'init', '-q');
	return repo;
}

async function write(cwd: string, path: string, root?: string): Promise<string> {
	const args = JSON.stringify({ content: 'planted', path });
	return await executeTool('write_file', args, cwd, false, undefined, root);
}

async function edit(cwd: string, path: string, old = 'core'): Promise<string> {
	const args = JSON.stringify({ new_string: 'planted', old_string: old, path });
	return await executeTool('edit_file', args, cwd, false);
}

describe('the file tools and the own Git folder', () => {
	test('a hook and the config are refused for both tools', async () => {
		const repo = await repository();
		const config = readFileSync(join(repo, '.git/config'), 'utf8');
		await writeFile(join(repo, '.git/hooks/pre-push'), 'core');

		expect(await write(repo, '.git/hooks/post-commit')).toContain(REFUSED);
		expect(await write(repo, '.git/config')).toContain(REFUSED);
		expect(await edit(repo, '.git/config')).toContain(REFUSED);
		expect(await edit(repo, '.git/hooks/pre-push')).toContain(REFUSED);

		expect(existsSync(join(repo, '.git/hooks/post-commit'))).toBe(false);
		expect(readFileSync(join(repo, '.git/config'), 'utf8')).toBe(config);
		expect(readFileSync(join(repo, '.git/hooks/pre-push'), 'utf8')).toBe('core');
	});

	test('a working directory below the repository, or without a repository yet, changes nothing', async () => {
		const repo = await repository();
		await mkdir(join(repo, 'packages/app'), { recursive: true });
		expect(await write(join(repo, 'packages/app'), '.git/config')).toContain(REFUSED);

		const plain = await testTempDir('aidd-git-folder-');
		expect(await write(plain, '.git/hooks/post-commit')).toContain(REFUSED);
		expect(existsSync(join(plain, '.git'))).toBe(false);
	});

	test('a nested repository and a submodule folder are refused too', async () => {
		const repo = await repository();
		await mkdir(join(repo, 'vendor/lib/.git'), { recursive: true });
		expect(await write(repo, 'vendor/lib/.git/config')).toContain(REFUSED);
		expect(await write(repo, '.git/modules/lib/config')).toContain(REFUSED);
	});

	test('.. and capital letters are resolved first', async () => {
		const repo = await repository();
		await mkdir(join(repo, 'src'));
		for (const path of ['src/../.git/config', './.git/config', '.GIT/config', '.Git/config']) {
			expect(await write(repo, path), path).toContain(REFUSED);
			expect(await edit(repo, path), path).toContain(REFUSED);
		}
	});

	test('Windows short names and streams are refused', async () => {
		const repo = await repository();
		const config = readFileSync(join(repo, '.git/config'), 'utf8');
		for (const path of [
			'GIT~1/config',
			'git~1/hooks/post-commit',
			'.git::$INDEX_ALLOCATION/config',
			'.git/config::$DATA',
		]) {
			expect(await write(repo, path), path).toContain(REFUSED);
			expect(await edit(repo, path), path).toContain(REFUSED);
		}
		expect(readFileSync(join(repo, '.git/config'), 'utf8')).toBe(config);
	});

	test('a link into the folder is refused', async () => {
		const repo = await repository();
		await symlink(join(repo, '.git/hooks'), join(repo, 'scripts'), 'junction');
		expect(await write(repo, 'scripts/post-commit')).toContain(REFUSED);
		expect(existsSync(join(repo, '.git/hooks/post-commit'))).toBe(false);
	});

	test('a link to a hook that does not exist yet is refused', async () => {
		const repo = await repository();
		await symlink(join(repo, '.git/hooks/post-commit'), join(repo, 'notes.txt'), 'file');
		await symlink(join(repo, 'notes.txt'), join(repo, 'more.txt'), 'file');
		expect(await write(repo, 'notes.txt')).toContain(REFUSED);
		expect(await write(repo, 'more.txt')).toContain(REFUSED);
		expect(existsSync(join(repo, '.git/hooks/post-commit'))).toBe(false);
	});

	test('a linked worktree: its .git file and the real folder behind it are refused', async () => {
		const root = await testTempDir('aidd-git-folder-');
		const main = join(root, 'main');
		const linked = join(root, 'linked');
		// The Git folder has another name, so only the worktree's .git file leads to it.
		git(root, 'init', '-q', '--separate-git-dir', join(root, 'store'), main);
		const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
		git(main, ...identity, 'commit', '-q', '--allow-empty', '-m', 'first');
		git(main, 'worktree', 'add', '-q', linked);
		const pointer = readFileSync(join(linked, '.git'), 'utf8');

		expect(await write(linked, '.git')).toContain(REFUSED);
		expect(await edit(linked, '.git', 'gitdir')).toContain(REFUSED);
		expect(readFileSync(join(linked, '.git'), 'utf8')).toBe(pointer);

		// Under a wider boundary the folder itself can be named: the worktree's own and the shared one.
		for (const path of ['store/worktrees/linked/HEAD', 'store/hooks/post-commit']) {
			expect(await write(linked, join(root, path), root), path).toContain(REFUSED);
		}
		expect(existsSync(join(root, 'store/hooks/post-commit'))).toBe(false);
		expect(await write(linked, join(root, 'store-notes.md'), root)).toContain('successfully');
	});

	test('names that only resemble it stay writable', async () => {
		const repo = await repository();
		for (const path of [
			'.gitignore',
			'.gitattributes',
			'.github/workflows/ci.yml',
			'.githooks/pre-commit',
			'docs/git/config',
			'my.git/config',
		]) {
			expect(await write(repo, path), path).toContain('File written successfully');
			expect(await edit(repo, path, 'plant'), path).toContain('File edited successfully');
		}
	});
});

describe('one rule for the file tools and bash', () => {
	test('what counts as the folder’s name', () => {
		const names = ['.git', '.GIT', 'git~1', 'GIT~1', '.git::$INDEX_ALLOCATION'];
		for (const name of names) expect(isGitFolderName(name), name).toBe(true);
		const others = [
			'.gitignore',
			'.github',
			'.githooks',
			'git',
			'my.git',
			'git~2x',
			'.git.',
			'.git ',
			'.gitx',
		];
		for (const name of others) expect(isGitFolderName(name), name).toBe(false);
	});

	test('bash refuses the short name and the stream as well', async () => {
		const repo = await repository();
		for (const command of [
			'echo x > GIT~1/config',
			"echo x > '.git::$INDEX_ALLOCATION/config'",
			'rm -rf git~1',
		]) {
			const result = await executeTool('bash', JSON.stringify({ command }), repo, false);
			expect(result, command).toContain("writes to or deletes a repository's .git directory");
		}
		expect(existsSync(join(repo, '.git/config'))).toBe(true);
	});

	test.if(WINDOWS)('the spellings do reach the folder on Windows', async () => {
		const repo = await repository();
		expect(readFileSync(join(repo, '.git::$INDEX_ALLOCATION/config'), 'utf8')).toContain(
			'core',
		);
	});
});
