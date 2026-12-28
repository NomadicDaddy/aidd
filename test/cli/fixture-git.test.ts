import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { testTempDir } from '../_helpers/temp.ts';
import { runGit } from './_helpers/fixture-git.ts';

async function failure(projectDir: string, args: string[]): Promise<string> {
	return runGit(projectDir, args).then(
		() => 'succeeded',
		(err: unknown) => (err as Error).message,
	);
}

test('a git step that fails without a word still says what state it left', async () => {
	const root = await testTempDir('fixture-git-');
	await runGit(root, ['init']);
	// Without it git on Windows warns about line endings, and the quiet failure isn't silent.
	await runGit(root, ['config', 'core.autocrlf', 'false']);
	expect(await failure(root, ['rev-parse', '--verify', 'HEAD'])).toContain(
		'HEAD: does not resolve (fatal:',
	);

	await writeFile(join(root, 'a.txt'), 'one\n');
	await runGit(root, ['add', '.']);
	const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
	await runGit(root, [...identity, 'commit', '-m', 'one']);
	const head = (await runGit(root, ['rev-parse', 'HEAD'])).trim();
	await writeFile(join(root, 'a.txt'), 'two\n');
	// --quiet exits with 1 and prints nothing, as a git that was ended from outside does.
	const quiet = ['diff', '--quiet'];
	expect(await failure(root, quiet)).toBe(
		`git diff --quiet exited 1; stderr: (empty); stdout: (empty)\nHEAD: ${head}\nlock files: none`,
	);
	await writeFile(join(root, '.git', 'index.lock'), '');
	expect(await failure(root, quiet)).toContain('lock files: index.lock');
});
