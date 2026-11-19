import { describe, expect, test } from 'bun:test';

import { checkBashWorkspacePolicy } from '../../shared/src/agent/tools/shell-policy';

// The bash tool denies the force-push spellings it can read up front; the repository's pre-push
// guard refuses the rewrite itself whatever it was spelled as. Both are needed: the policy gives
// the agent a reason before anything runs, the hook catches what the policy cannot see.
describe('shell workspace policy — pushes that rewrite the remote', () => {
	const cwd = '/workspace/project';
	const denied = (command: string): void => {
		expect(checkBashWorkspacePolicy(command, cwd)).toContain('destructive git');
	};
	const allowed = (command: string): void => {
		expect(checkBashWorkspacePolicy(command, cwd)).toBeNull();
	};

	test('blocks every force flag git accepts', () => {
		denied('git push --force');
		denied('git push -f origin main');
		denied('git push origin main -f');
		denied('git push --force-with-lease origin main');
		denied('git push --force-with-lease=main:abc123 origin main');
		denied('git push --force-if-includes --force-with-lease origin main');
		denied('git push --forc origin main');
	});

	test('blocks a forcing or deleting refspec with no flag at all', () => {
		denied('git push origin +main');
		denied('git push origin :old-branch');
		denied('git push origin +refs/heads/main:refs/heads/main');
	});

	// Options end at `--`, but the refspecs after it are still read (destructive-git-judged-per-word
	// clause 7 and criterion 10): these returned null when reading stopped there.
	test('reads the refspecs after -- and --end-of-options', () => {
		denied('git push -- origin +main');
		denied('git push -- origin :main');
		denied("git push -- origin '+refs/heads/main:refs/heads/main'");
		denied('git push --end-of-options origin +main');
		allowed('git push -- origin main');
		allowed('git push -- origin HEAD:refs/heads/feature');
		allowed('git push -o ci.skip -- origin main');
	});

	test('blocks remote deletions, mirrors and prunes', () => {
		denied('git push --delete origin old');
		denied('git push -d origin old');
		denied('git push --mirror backup');
		denied('git push --prune origin');
	});

	test('reads a push option value as a value, and the flag after it as a flag', () => {
		denied('git push -o ci.skip -f origin main');
		denied('git push --push-option ci.skip --force origin main');
	});

	test('blocks the spelling wherever it is run from', () => {
		denied('git -C ../other push --force');
		denied('cd src && git push -f');
		denied('pwsh -c "git push --force origin main"');
		denied('echo origin | xargs git push');
		denied('git push origin "$BRANCH"');
	});

	test('allows pushes that cannot rewrite anything', () => {
		allowed('git push');
		allowed('git push origin main');
		allowed('git push -u origin feature');
		allowed('git push origin HEAD:refs/heads/feature');
		allowed('git push -o ci.skip origin main');
		allowed('git push --push-option=ci.skip origin main');
		allowed('git push --tags origin');
		allowed('git push --dry-run origin main');
		allowed('git push --no-force-with-lease origin main');
		allowed('git log --oneline -3 && git push origin main');
	});

	// The pre-push guard is a hook, so whatever skips it is a forced push the policy must see. Each
	// of the finding's strings moved a remote branch with a forced update in a disposable
	// repository while the policy returned null (destructive-git-judged-per-word clause 6 and
	// criterion 9).
	test('blocks a push that skips the pre-push guard', () => {
		denied("git -c alias.x='push --force --no-verify origin main' x");
		denied('x="git push --force --no-verify origin main"; $x');
		denied(
			'git -c remote.origin.push=+refs/heads/main:refs/heads/main push --no-verify origin',
		);
		denied('git -c remote.origin.mirror=true push --no-verify origin');
		denied(
			'git -c core.hooksPath=none -c remote.origin.push=+refs/heads/main:refs/heads/main push origin',
		);
		denied('git push --no-verify origin main');
		denied('git push --no-veri origin main');
		denied('git -c remote.origin.mirror=true push origin');
		denied('GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=x git push');
	});

	test('blocks git config writing a setting that turns the guard off', () => {
		denied('git config core.hooksPath none');
		denied('git config --local remote.origin.push +refs/heads/main:refs/heads/main');
		denied('git config remote.origin.mirror true');
		allowed('git config --get core.hooksPath');
		allowed('git config remote.origin.pushurl https://example.invalid/r.git');
		allowed('git -c core.hooksPath=.githooks commit -m x');
	});

	test('judges an alias the command defines as what it expands to', () => {
		denied("git -c alias.x='reset --hard' x");
		denied("git -c alias.x='!git reset --hard' x");
		denied('git -c alias.p=push p --force origin main');
		denied('git --config-env=alias.x=EVIL x');
		denied('GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0=reset git x --hard');
		allowed("git -c alias.st='status --short' st");
		allowed('git -c alias.p=push p origin main');
	});

	// Morticia's review of ef8c34c7 (#45569): the alias reader stopped at the first bare word and
	// read one level, and a mirror, an include or a substitute config file went unseen.
	test('reads an alias past global options and through a chain of aliases', () => {
		denied("git -C . -c alias.x='push --force origin main' x");
		denied("git -c alias.x='push --no-verify origin main' -C . x");
		denied("git -c alias.a=b -c alias.b='push --force origin main' a");
		denied('git -c alias.a=b -c alias.b=a a');
		// Git reads an alias head with shell quoting, so each of these names alias b (#45583).
		for (const head of [`'"b"'`, `"'b'"`, `'b""'`, `'"b" '`, `'\\b'`, `' b'`]) {
			denied(`git -c alias.a=${head} -c alias.b='push --force origin main' a`);
		}
		allowed(`git -c alias.a='"b"' -c alias.b=status a`);
		allowed("git -C . -c alias.st='status --short' st");
		allowed("git -c alias.a=b -c alias.b='log --oneline' a");
	});

	test('blocks a mirror remote, an include and a substitute config on a push', () => {
		denied('git remote add --mirror=push m https://example.invalid/r.git');
		denied('git remote add --mirror m https://example.invalid/r.git');
		denied('git -c include.path=cfg push origin main');
		denied('git -c includeIf.onbranch:main.path=cfg push origin main');
		denied('GIT_CONFIG_GLOBAL=cfg git push origin main');
		denied('GIT_CONFIG_SYSTEM=cfg git push origin main');
		allowed('git remote add origin https://example.invalid/r.git');
		allowed('git -c include.path=cfg log');
		allowed('git log --grep=push -- core.hooksPath');
	});
});
