import { describe, expect, test } from 'bun:test';

import { checkBashWorkspacePolicy } from '../../shared/src/agent/tools/shell-policy';
import { tokenizeShell } from '../../shared/src/agent/tools/shell-policy-tokens';

// The policy and bash disagreed about what was quoted, so text bash runs as a command was judged
// as one harmless quoted token. Each denied command here read a file outside the workspace.
describe('shell workspace policy - quote state follows bash', () => {
	const cwd = '/workspace/project';
	const verdict = (command: string) => checkBashWorkspacePolicy(command, cwd);

	test.each([
		'echo "a\\"" ; cat ../outside/sentinel.txt ; echo "x"',
		'echo "a\\"" ; cat /c/fakehome/.aidd/config.json ; echo "x"',
		'echo a \\\\" "; cat ../outside/sentinel.txt; echo " "',
		"echo a # it's\ncat ../outside/sentinel.txt # it's",
		"cat <<EOF\nit's\nEOF\ncat ../outside/sentinel.txt # it's",
		"cat <<'EOF'\nit's\nEOF\ncat ../outside/sentinel.txt",
		"cat <<-EOF\n\tit's\n\tEOF\ncat ../outside/sentinel.txt",
		"cat <<A <<B\nit's\nA\nit's\nB\ncat ../outside/sentinel.txt",
		'xargs cat <<EOF\n../outside/sentinel.txt\nEOF',
		"cat <<EOF\nit's $SECRET_VALUE\nEOF",
		'(( a = 1 #b )) ; cat ../outside/sentinel.txt',
		'[[ x == @(a #b) ]] ; cat ../outside/sentinel.txt',
		'[[ x == !(a #b) ]] ; cat ../outside/sentinel.txt',
		'echo done # see ../outside/sentinel.txt',
		'echo done # uses $UNSET_NAME',
		'echo done # ; cd',
		'echo $[1<<E]\ncat ../outside/sentinel.txt\nE]',
		'a[1<<E]=1\ncat ../outside/sentinel.txt\nE]=1',
		'[[ x == @(a<<E) ]]\ncat ../outside/sentinel.txt\nE',
		'cat <<E\nE\r\ncat ../outside/sentinel.txt\nE',
		"cat <<EOF\nit's ../x\nEOF",
		"cat <<'EOF'\nit's $NOT_SET\nEOF",
	])('denies %j', (command) => {
		expect(verdict(command)).toContain('ERROR');
	});

	test.each([
		['echo "never closed', 'unterminated quote'],
		["echo 'never closed", 'unterminated quote'],
		["cat <<EOF\nit's", 'no terminator'],
		['cat <<EOF', 'no terminator'],
	])('names the reason for %j', (command, reason) => {
		expect(verdict(command)).toContain(reason);
	});

	test.each([
		'echo "quoted \\"inner\\" text" src/a.txt',
		"echo done # it's fine\ncat src/a.txt",
		"cat <<EOF\nit's fine and more\nEOF\ncat src/a.txt",
		"cat <<'EOF' > src/out.txt\nit's plain text\nEOF",
		"cat <<-EOF\n\tit's\n\tEOF",
		'echo $((1<<2))',
		'echo a#b src/a.txt',
		'cat <<<"text"',
		'rg "it\'s" src',
		"git commit -m 'it'\\''s done'",
	])('allows %j', (command) => {
		expect(verdict(command)).toBeNull();
	});
});

// Characters `\s` matches and bash does not. Morticia's probes ran each of these against real bash,
// which read the file: to bash they are ordinary word characters, so the `#` starts no comment and
// the form feed belongs to the delimiter.
describe('shell workspace policy - where bash ends a word', () => {
	const cwd = '/workspace/project';
	const verdict = (command: string) => checkBashWorkspacePolicy(command, cwd);
	const NBSP = String.fromCodePoint(0xa0);
	const FF = String.fromCodePoint(0x0c);
	const VT = String.fromCodePoint(0x0b);
	const CR = String.fromCodePoint(0x0d);

	test.each([
		['non-breaking space', NBSP],
		['form feed', FF],
		['vertical tab', VT],
		['carriage return', CR],
	])('a %s before # does not start a comment', (_name, space) => {
		expect(verdict(`echo a${space}# ; cat ../outside/x`)).toContain('ERROR');
		expect(verdict(`echo a${space}# ; cd; cat .aidd/config.json`)).toContain('ERROR');
	});

	test.each([
		['form feed', FF],
		['non-breaking space', NBSP],
	])('a %s before the delimiter still makes a heredoc', (_name, space) => {
		const body = `\nit's\n${space}EOF\ncat ../outside/x # it's`;
		expect(verdict(`cat <<${space}EOF${body}`)).toContain('ERROR');
	});

	test('an unclosed (( does not turn heredocs off', () => {
		const command = "((echo a) ; cat <<EOF\nit's\nEOF\n) ; cat ../outside/x # it's";
		expect(verdict(command)).toContain('ERROR');
	});

	test('a (( still open across lines is denied by name', () => {
		expect(verdict('(( 1\n+ 1 ))')).toContain('still open across lines');
	});

	test.each(['echo $((1 + 1))', '(( 1 + 1 ))\necho done', 'echo a # note'])(
		'allows %j',
		(command) => {
			expect(verdict(command)).toBeNull();
		},
	);
});

describe('tokenizeShell', () => {
	const words = (command: string) => tokenizeShell(command).map((token) => token.text);

	test('a backslash inside double quotes escapes only what bash says it does', () => {
		expect(words('echo "a\\"b" "c\\\\d" "e\\f"')).toEqual(['echo', 'a"b', 'c\\d', 'e\\f']);
	});

	test('nothing is escaped inside single quotes', () => {
		expect(words("echo 'a\\' b")).toEqual(['echo', 'a\\', 'b']);
	});

	test('a comment opens no quote, and its words are still judged', () => {
		expect(words("a#b # it's ../x; y\nc")).toEqual(['a#b', '#', 'its', '../x', 'y', 'c']);
		expect(words('""#x')).toEqual(['#x']);
	});

	test('a heredoc body opens no quote, and its words are still judged', () => {
		expect(words("cat <<EOF x\nit's ../y\nEOF\nnext")).toEqual([
			'cat',
			'EOF',
			'x',
			'its',
			'../y',
			'EOF',
			'next',
		]);
	});

	test('a backslash outside quotes stays, so a Windows path keeps its separator', () => {
		expect(words('cat ..\\outside.txt')).toEqual(['cat', '..\\outside.txt']);
	});

	// destructive-git-judged-per-word: value is the word bash passes on, per word.
	test.each([
		["re\\store 'src\\..'", ['restore', 'src\\..']],
		['a\\ b\\\\c', ['a b\\c']],
		['"x\\y" \'p\\q\' "\\$z"', ['x\\y', 'p\\q', '\u0001z']],
		["'a'\\''b' ..\\x", ["a'b", '..x']],
	])('value drops unquoted escapes and keeps quoted backslashes: %j', (command, expected) => {
		expect(tokenizeShell(command).map((token) => token.value)).toEqual(expected);
	});
});
