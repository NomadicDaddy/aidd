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
		// A -t clustered with other options, its folder attached (Morticia #101488).
		'cp -vt.git/hooks evil',
		'cp -rt.git/hooks evil',
		'install -Dt.git/hooks evil',
		'ln -svt.git/hooks evil',
		// Grouped and abbreviated options GNU accepts (Roger #101489).
		'install -dv .git/hooks build',
		'install -vd .git/x',
		'install --dir .git/x',
		'install --directory .git/hooks build',
		'cp --target .git/hooks evil',
		'cp --target=.git/hooks evil',
		'ln --t=.git/hooks evil',
		// -t's folder is a target for mv, whose operands are all written.
		'mv -t .git/x a',
		'mv --target-directory=.git a',
		// A quoted target after a real redirection is still the target.
		'echo x > ".git/config"',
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
		// A predicate consumes its value, so these name files and change nothing (Roger #101487).
		'find .git -name -delete',
		'find .git -name -fprint -print',
		'find .git -path -exec -print',
		// After --, an option-shaped word is a literal operand, here only read.
		'cp -- -t .git/config backup',
		'install -- -d .git/config backup',
		// A value-taking letter ends the cluster: -m's value holds the d and t.
		'install -mdt .git/config backup',
		'cp --target=backup .git/config',
		// One parse: a d inside -t's folder is not directory mode (Roger #101500, Morticia #101503).
		'install -tbuild .git/config',
		'install -tdist .git/config',
		'install -t build .git/config',
		'install --target=dist .git/config',
		// -S takes the next word, so it is not an operand.
		'cp -S t .git/config backup',
		// A > inside quotes is text, not a redirection.
		'echo "x > .git/config"',
		"grep '>> .git/config' notes.txt",
		"printf '%s\\n' 'a > .git/HEAD'",
	])('allows a command that leaves the .git directory alone: %j', (command) => {
		expect(verdict(command)).toBeNull();
	});

	// A lone `ln TARGET` makes its link, named after the target, in the folder it runs in.
	test('a single-operand ln is judged where it makes its link', () => {
		const hooks = '/workspace/project/.git/hooks';
		const inHooks = (command: string) => checkBashWorkspacePolicy(command, hooks, cwd);
		expect(inHooks('ln -s ../../evil.sh')).toContain(GIT_DIRECTORY);
		expect(inHooks('ln ../../evil.sh')).toContain(GIT_DIRECTORY);
		// -S's value is not a second operand, so the link is still made in place.
		expect(inHooks('ln -S bak -s ../../evil.sh')).toContain(GIT_DIRECTORY);
		expect(verdict('cd .git/hooks && ln -s evil.sh')).toContain(GIT_DIRECTORY);
		expect(verdict('ln -s .git/config')).toBeNull();
	});

	// The first `t` in a cluster takes the rest of the word, even when the folder holds a `t`
	// (Roger #101497, Morticia #101498). Reading to the last `t` would judge only a suffix.
	test('a clustered -t keeps its whole attached folder', () => {
		const inGit = (command: string) =>
			checkBashWorkspacePolicy(command, '/workspace/project/.git', cwd);
		expect(inGit('cp -vtattic evil')).toContain(GIT_DIRECTORY);
		expect(verdict('cp -vtattic .git/config')).toBeNull();
		// `t.git` is not `.git`; a suffix read would see `.git/hooks` and refuse.
		expect(verdict('cp -vtt.git/hooks .git/config')).toBeNull();
		expect(verdict('install -Dtt.git evil')).toBeNull();
		for (const command of [
			'cp -vt.git/hooks evil',
			'install -Dt.git/hooks evil',
			'ln -st.git/x a',
		]) {
			expect(verdict(command)).toContain(GIT_DIRECTORY);
		}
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
