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
		// A quoted backslash is kept, and Git for Windows reads it as a separator.
		String.raw`echo x > '.git\config'`,
		// Part quoted, part escaped: bash drops the unquoted backslash.
		String.raw`echo x >".g"\it/config`,
		// And keeps the quoted one, a separator to Git for Windows.
		String.raw`echo x >\.'git\config'`,
		// The same per-word reading for a command's own targets.
		String.raw`r\m -rf '.git\index'`,
		String.raw`m\v x '.git\config'`,
		String.raw`t\ee '.git\config'`,
		'echo x 3<> .git/index',
		'echo x >| .git/config',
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
		// Escapes give the literal names `a>.git/x` and `.git /x`, neither a .git folder (Morticia #101540).
		String.raw`echo x > a\>.git/x`,
		// A part-quoted word is read as bash reads it: this writes the file `.gitx`.
		String.raw`echo x > '.git'\x`,
	])('%s is allowed', (command) => {
		expect(verdict(command)).toBeNull();
	});

	// An escaped `>` is a word, so this check sees no redirection. The workspace path check refuses
	// the word `\>` itself as a path, which predates this check and is not what is pinned here.
	test('an escaped > is not a redirection', () => {
		expect(verdict(String.raw`echo x \> .git/config`) ?? '').not.toContain(GIT_DIRECTORY);
	});
	// `.git\ /x` is the file `.git /x`, not a .git folder. The workspace path check refuses `/x` as
	// an absolute path, which also predates this check.
	test('an escaped space keeps the target one name', () => {
		expect(verdict(String.raw`echo x > .git\ /x`) ?? '').not.toContain(GIT_DIRECTORY);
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
