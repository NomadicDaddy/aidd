import { describe, expect, test } from 'bun:test';

import { checkBashWorkspacePolicy } from '../../shared/src/agent/tools/shell-policy';

// Each denied form below returned null on 61af6526 (audit-git-destructive-safety-1793521887). In a
// disposable repository, the config write let a bare `git clean -d` delete an untracked file, and
// `rm -rf .git` removed the repository with its history.
const GIT_DIRECTORY = '.git directory';

describe('shell workspace policy - writes to a .git directory', () => {
	const cwd = '/workspace/project';
	const verdict = (command: string) => checkBashWorkspacePolicy(command, cwd);

	test.each([
		'rm -rf .git',
		'rm .git/index',
		'rm -rf -- .git',
		'printf x >> .git/config',
		String.raw`printf '[clean]\n\trequireForce = false\n' >> .git/config`,
		'echo x 2>&1 > .git/HEAD',
		'cp x .git/config',
		'cp x y .git',
		'cp -t .git x',
		'cp --target-directory=.git x',
		'install -d .git/hooks build',
		'mv .git old-git',
		'mv x .git/HEAD',
		'ln -sf x .git/HEAD',
		'echo x | tee -a .git/config',
		'dd if=/dev/zero of=.git/index count=1',
		'rmdir .git/refs/tags',
		'unlink .git/index',
		'rm -rf ./.git/',
		'rm -rf src/../.git',
		'rm -rf vendor/lib/.git',
		'rm -rf .GIT',
		'rm -rf .gi?',
		"rm -rf '.git'",
		String.raw`rm -rf .g\it`,
		'x=.git; rm -rf $x',
	])('denies a write to or deletion of a .git directory: %j', (command) => {
		expect(verdict(command)).toContain(GIT_DIRECTORY);
	});

	// A find is judged by its parts: start paths only when it changes what it finds.
	test.each([
		'find .git -delete',
		'find .git -name "*.lock" -exec rm {} +',
		String.raw`find . -exec rm .git/index \;`,
		'find . -fprint .git/list',
		'find -L .git -delete',
	])('denies a find that changes a .git directory: %j', (command) => {
		expect(verdict(command)).toContain(GIT_DIRECTORY);
	});

	test.each([
		'cat .git/config',
		'ls .git',
		'grep -n url .git/config',
		'cp .git/config config-backup.txt',
		'cp -t backup .git/config',
		'ln -s .git/config config-link',
		"find .git -name '*.lock'",
		'find . -name .git -prune -o -print',
		"find . -path '*/.git/*' -print",
		'rm .gitignore',
		'rm -rf .github',
		'echo x >> .gitattributes',
		'git status > .git-status.txt',
		'rm -rf *',
	])('allows a command that leaves the .git directory alone: %j', (command) => {
		expect(verdict(command)).toBeNull();
	});

	// A relative target is resolved where the command runs, and after each cd it makes.
	test('a target after cd is judged from the folder it runs in', () => {
		expect(verdict('cd .git && rm index')).toContain(GIT_DIRECTORY);
		expect(verdict('cd .git; echo x > config')).toContain(GIT_DIRECTORY);
		expect(verdict('cd .git && cat config')).toBeNull();
	});

	test('under a wider root, its own and another repository’s .git are both refused', () => {
		const root = '/workspace';
		const wide = (command: string) => checkBashWorkspacePolicy(command, cwd, root);
		expect(wide('rm -rf .git')).toContain(GIT_DIRECTORY);
		expect(wide('rm -rf ../other/.git')).toContain(GIT_DIRECTORY);
		expect(wide('echo x >> ../other/.git/config')).toContain(GIT_DIRECTORY);
		// Reading another repository's .git is refused by the git-elsewhere check (#65722) instead.
		expect(wide('cat .git/config')).toBeNull();
	});
});
