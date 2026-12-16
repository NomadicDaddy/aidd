import { describe, expect, test } from 'bun:test';

import { checkBashWorkspacePolicy } from '../../shared/src/agent/tools/shell-policy';

// #65722 stays closed under a wider root (remediation-20261216-native-no-project-run-reaches-
// fleet, criterion 4): git writes only in the run's own repository; elsewhere it may only read.
const root = '/apps';
const cwd = '/apps/aidd/data/scheduled-no-project';
// The new check, or a check that refuses the command before it: destructive git, or a write into
// a .git folder (shell-policy-git-dir.ts).
const refusal = /outside the run's own repository|destructive git|\.git directory/;

describe('shell workspace policy: git under a root wider than the working directory', () => {
	test('git in the run directory works as before', () => {
		for (const command of [
			'git status',
			'git add notes.md',
			'git commit -m "log review"',
			'git log --oneline -5',
			'git -C . commit -m x',
		]) {
			expect(checkBashWorkspacePolicy(command, cwd, root), command).toBeNull();
		}
	});

	test('a write against aidd or another repository under the root is refused', () => {
		for (const target of ['/apps/aidd', '/apps/lockstep', '../..', '../../../lockstep']) {
			for (const write of [
				'commit -m x',
				'reset HEAD~1',
				'checkout main',
				'add .',
				'config user.name x',
				'tag v9',
				'stash',
				'pull',
				'merge main',
				'rebase main',
				'branch -D old',
				'update-ref refs/heads/main HEAD',
			]) {
				const command = `git -C ${target} ${write}`;
				expect(checkBashWorkspacePolicy(command, cwd, root), command).toMatch(refusal);
			}
		}
	});

	test('every way of pointing git elsewhere is read', () => {
		for (const command of [
			'git --git-dir=/apps/aidd/.git commit -m x',
			'git --git-dir /apps/aidd/.git commit -m x',
			'git --work-tree=/apps/aidd add .',
			'GIT_DIR=/apps/aidd/.git git commit -m x',
			'env GIT_WORK_TREE=/apps/aidd git add .',
			'cd /apps/aidd && git commit -m x',
			'cd ../.. ; git reset HEAD~1',
			'pushd /apps/lockstep && git checkout main',
			'git -C/apps/aidd commit -m x',
			'git -c core.worktree=/apps/aidd checkout main',
			// Another repository's .git folder may not be named at all, even to read.
			'git --git-dir=/apps/aidd/.git rev-parse HEAD',
			'echo x > /apps/aidd/.git/HEAD',
			'cat ../../.git/config',
		]) {
			expect(checkBashWorkspacePolicy(command, cwd, root), command).toMatch(refusal);
		}
	});

	test('reading another repository under the root is allowed', () => {
		for (const command of [
			'git -C /apps/aidd log --oneline -20',
			'git -C /apps/lockstep status --short',
			'git -C /apps/aidd diff HEAD~1 --stat',
			'git -C /apps/aidd show HEAD:package.json',
			'cd /apps/lockstep && git log -5',
			'git -C /apps/aidd rev-parse HEAD',
		]) {
			expect(checkBashWorkspacePolicy(command, cwd, root), command).toBeNull();
		}
	});

	test('a wrapper that runs git somewhere else is read as leaving (#100847)', () => {
		for (const command of [
			'env -C ../.. git commit -am x',
			'env -C/apps/aidd git commit -am x',
			'env --chdir=/apps/aidd git commit -am x',
			'env --chdir /apps/lockstep git reset HEAD~1',
			'env -i -C ../.. git commit -am x',
			'env -C /apps/aidd watch -n1 "git commit -am x"',
			'find /apps/aidd -maxdepth 0 -execdir git commit -am x \\;',
			'sudo git -C . commit -m x',
		]) {
			expect(checkBashWorkspacePolicy(command, cwd, root), command).toMatch(refusal);
		}
		// `env -S` splits a string into a command line; the shell-construct rule refuses it first.
		expect(
			checkBashWorkspacePolicy('env -S "git -C ../.. commit" true', cwd, root),
		).not.toBeNull();
		for (const command of [
			'env -C ../.. git log --oneline -5',
			'env -C notes git commit -m x',
			'env -u PAGER git commit -m x',
			'command git commit -m x',
			'nice git add notes.md',
		]) {
			expect(checkBashWorkspacePolicy(command, cwd, root), command).toBeNull();
		}
	});

	test('git elsewhere that the check cannot read is refused', () => {
		for (const command of [
			'git -C /apps/aidd $SUB -m x',
			'git -C /apps/aidd "$SUB"',
			'git -C /apps/aidd -c core.editor=x log',
			'git -C /apps/aidd --exec-path=/x log',
			'git -C /apps/aidd grep -Ovim TODO',
		]) {
			expect(checkBashWorkspacePolicy(command, cwd, root), command).not.toBeNull();
		}
	});

	test('a project run keeps the existing rules: it cannot reach another repository at all', () => {
		expect(checkBashWorkspacePolicy('git -C /apps/aidd log', cwd)).toContain(
			'outside workspace',
		);
		expect(checkBashWorkspacePolicy('git commit -m x', cwd)).toBeNull();
	});
});
