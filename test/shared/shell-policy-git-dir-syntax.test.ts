import { describe, expect, test } from 'bun:test';

import { checkBashWorkspacePolicy } from '../../shared/src/agent/tools/shell-policy';

// Roger's consolidated sweep on bb48ed1c (#101531): find's leading `--` and implicit start,
// redirections read from the shell scanner, and globs matched without building a regex.
const GIT_DIRECTORY = '.git directory';
const cwd = '/workspace/project';
const inGit = '/workspace/project/.git';

function verdict(command: string, folder = cwd): string | null {
	return checkBashWorkspacePolicy(command, folder, cwd);
}

describe('shell workspace policy - .git-directory syntax', () => {
	// `--` may end find's leading options, and with no start path find starts where it runs.
	test.each([
		['find -- .git -delete', cwd],
		['find -L -- .git -exec rm {} +', cwd],
		['find -delete', inGit],
		['find -name x -delete', inGit],
		['find -- -delete', inGit],
	])('%s (in %s) is refused', (command, folder) => {
		expect(verdict(command, folder)).toContain(GIT_DIRECTORY);
	});
	test('a find that only descends into .git stays the documented exclusion', () => {
		expect(verdict('find -delete')).toBeNull();
		expect(verdict('find -- . -name x -print', inGit)).toBeNull();
	});

	// A redirection target is the whole word bash reads after the operator.
	test.each([
		'echo x >.g"it"/config',
		"echo x > '.g'it/config",
		'echo x >.gi""t/config',
		'printf x >&.git/config',
		'cat <> .git/index',
		'echo x &>> .git/log',
		'echo x 2>>.git/log',
		String.raw`echo x >.git\/config`,
		// Bash drops the unquoted backslash, so this writes .git/config.
		String.raw`echo x >.g\it/config`,
	])('%s is refused', (command) => {
		expect(verdict(command)).toContain(GIT_DIRECTORY);
	});
	// A quoted `>`, a descriptor duplication and a comment write nothing.
	test.each([
		"echo '>' .git/config",
		'echo x >&2',
		'echo x 2>&1',
		'echo x >&-',
		'echo x # > .git/config',
		'cat <<EOF\n> .git/config\nEOF',
	])('%s is allowed', (command) => {
		expect(verdict(command)).toBeNull();
	});

	// An escaped `>` is a word, so this check sees no redirection. The workspace path check refuses
	// the word `\>` itself as a path, which predates this check and is not what is pinned here.
	test('an escaped > is not a redirection', () => {
		expect(verdict(String.raw`echo x \> .git/config`) ?? '').not.toContain(GIT_DIRECTORY);
	});

	// Glob segments are matched the way bash matches them, and never throw.
	test.each([
		'rm -rf .gi[st]',
		'rm -rf .g[!x]t',
		'rm -rf .g[^x]t',
		'rm -rf .[g]it',
		'rm -rf .g[a-z]t',
		'rm -rf .G?T',
	])('%s is refused', (command) => {
		expect(verdict(command)).toContain(GIT_DIRECTORY);
	});
	// A POSIX class this can't match gets the normal refusal instead of an error.
	test('a POSIX bracket class is refused, not thrown', () => {
		expect(() => verdict('rm -rf .gi[[:alpha:]]')).not.toThrow();
		expect(verdict('rm -rf .gi[[:alpha:]]')).toContain(GIT_DIRECTORY);
	});
	// A reversed range or an unclosed bracket matches no .git, and judging it throws nothing.
	test.each(['rm -rf .gi[t-a]', 'rm -rf .gi[x]', 'rm -rf .gi[', 'rm -rf .gi[]'])(
		'%s is allowed',
		(command) => {
			expect(() => verdict(command)).not.toThrow();
			expect(verdict(command)).toBeNull();
		},
	);
});
