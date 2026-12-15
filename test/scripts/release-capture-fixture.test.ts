import { afterEach, describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
	describeGitFailure,
	fixtureCommitter,
	fixtureGit,
	fixtureGitEnv,
	runFixtureGit,
} from '../_helpers/release-capture.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// The release-capture fixture's git helper once threw an empty Error when git failed without
// writing to stderr, so a red full run could not say why. It now says what git did, and runs git
// in an environment nothing inherited can redirect.

function repo(name: string): string {
	const root = testTempDirSync(name);
	fixtureGit(root, 'init', '--quiet');
	fixtureGit(root, 'config', 'user.name', 'Capture fixture');
	fixtureGit(root, 'config', 'user.email', 'capture@example.invalid');
	return root;
}

function thrown(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
	throw new Error('expected the call to throw');
}

describe('the release-capture fixture explains a failed git call', () => {
	test('a quiet failure names the command, its exit and the empty output', () => {
		const root = repo('fixture-git-quiet');
		const message = thrown(() =>
			fixtureGit(root, 'rev-parse', '--verify', '--quiet', 'refs/heads/no-such-branch'),
		);
		expect(message).toBe(
			'git rev-parse --verify --quiet refs/heads/no-such-branch exited 1; stderr: (empty); stdout: (empty)',
		);
	});

	test("a failure that writes to stderr carries git's own text", () => {
		const root = repo('fixture-git-loud');
		const message = thrown(() => fixtureGit(root, 'checkout', 'no-such-branch'));
		expect(message).toStartWith('git checkout no-such-branch exited 1; stderr: ');
		expect(message).toContain('no-such-branch');
		expect(message).not.toContain('stderr: (empty)');
	});

	// On Windows, Bun 1.4.5 throws ENOENT for a missing executable rather than returning a null
	// exit, so this is the start failure fixtureGit can actually see there.
	test('a git that cannot start names the command and the reason', () => {
		const root = testTempDirSync('fixture-git-missing');
		const message = thrown(() =>
			runFixtureGit(root, ['status'], { executable: 'aidd-no-such-git-executable' }),
		);
		expect(message).toStartWith('git status could not start: ');
		expect(message).toContain('aidd-no-such-git-executable');
	});

	// A POSIX signal or an exit with no code reaches fixtureGit as exitCode null; Windows reports
	// neither, so the wording is checked on the formatter.
	test('an exit with no code says whether a signal ended it', () => {
		const outcome = { exitCode: null, stderr: '', stdout: '' };
		expect(describeGitFailure(['commit'], { ...outcome, signalCode: 'SIGKILL' })).toBe(
			'git commit was killed by SIGKILL; stderr: (empty); stdout: (empty)',
		);
		expect(describeGitFailure(['commit'], { ...outcome, signalCode: null })).toBe(
			'git commit exited with no code and no signal (git may not have started); stderr: (empty); stdout: (empty)',
		);
	});
});

describe('the release-capture fixture runs git in its own environment', () => {
	const saved = { dir: process.env['GIT_DIR'], lower: process.env['git_work_tree'] };

	afterEach(() => {
		for (const [key, value] of [
			['GIT_DIR', saved.dir],
			['git_work_tree', saved.lower],
		] as const) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});

	// fixtureGit builds git's environment from process.env on every call. If it stopped passing
	// that sanitized environment, git would take its committer from the repository's user.name
	// instead, and if it stopped filtering, the bogus GIT_DIR would break the commit.
	test('an inherited GIT_ variable, in any case, never reaches git', () => {
		const root = repo('fixture-git-polluted');
		process.env['GIT_DIR'] = join(root, 'not-a-repository');
		process.env['git_work_tree'] = join(root, 'elsewhere');
		writeFileSync(join(root, 'file.txt'), 'x\n');

		fixtureGit(root, 'add', 'file.txt');
		fixtureGit(root, 'commit', '--quiet', '-m', 'polluted caller');

		expect(fixtureGit(root, 'log', '-1', '--format=%cn')).toBe(fixtureCommitter);
		expect(fixtureGit(root, 'rev-parse', '--show-toplevel')).toBe(root.replaceAll('\\', '/'));
	});

	test('the environment drops every GIT_ variable and shuts out global and system config', () => {
		const env = fixtureGitEnv({ GIT_DIR: '/x', Git_Index_File: '/y', PATH: '/bin' });
		expect(env['GIT_DIR']).toBeUndefined();
		expect(env['Git_Index_File']).toBeUndefined();
		expect(env['PATH']).toBe('/bin');
		expect(env['GIT_CONFIG_NOSYSTEM']).toBe('1');
		expect(env['GIT_CONFIG_GLOBAL']).toBeDefined();
	});
});
