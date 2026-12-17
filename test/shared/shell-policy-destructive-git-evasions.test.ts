import { resolve } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { checkBashWorkspacePolicy } from '../../shared/src/agent/tools/shell-policy';

// The 2026-10-01 GIT_DESTRUCTIVE_SAFETY audit attacked the tokenised check a third time. Every
// denied string below returned null and was run in a throwaway repository, where it discarded two
// edited tracked files or deleted an untracked one. They are grouped by what bash or git does to
// the text that the check did not do.
describe('shell workspace policy - destructive git, what bash and git do to the text', () => {
	const cwd = '/workspace/project';
	const verdict = (command: string) => checkBashWorkspacePolicy(command, cwd);
	const root = resolve(cwd).split('\\').join('/');

	// Bash deletes a backslash-newline pair before it reads words.
	test.each([
		'git res\\\net --hard',
		'gi\\\nt reset --hard',
		'git reset\\\n --hard',
		'git reset \\\n--hard',
		'git \\\nreset --hard',
		'git clean \\\n-fdx',
		'git checkout \\\n.',
	])('denies a command split by a line continuation: %j', (command) => {
		expect(verdict(command)).toContain('destructive git');
	});

	// Bash lifts a redirection out of the command wherever it stands.
	test.each([
		'git >o.txt reset --hard',
		'git 2>&1 reset --hard',
		'git <in.txt reset --hard',
		'git reset 2>&1 --hard',
		'git reset >&2 --hard',
		'git reset <&0 --hard',
		'git reset &> o.txt --hard',
		'git reset >| o.txt --hard',
		'git clean 2>&1 -fdx',
		'git clean 2>&1 --force',
		'git restore 2>&1 .',
		'git checkout 2>&1 .',
		'git checkout 2>&1 -f',
		'git switch 2>&1 -f main',
		'git reset 2>&1 HEAD~3',
		// A backslash makes `>` an argument, so the flag after it is still a flag.
		String.raw`git reset \> --hard`,
	])('denies a command with a redirection inside it: %s', (command) => {
		expect(verdict(command)).toContain('destructive git');
	});

	// Git stops reading options at `--`, hands the rest of a short cluster to the first letter
	// that takes a value, and never reads a value as a flag.
	test.each([
		'git clean -fdx -- . -n',
		'git clean -fd -- . --dry-run',
		'git clean -f --end-of-options . -n',
		'touch ./--staged; git add ./--staged; git restore -- . --staged',
		'git clean -fe-n',
		'git clean -fe.tmp',
		'git clean -fen',
		'git clean -fdxen',
		'git checkout -fb2',
		'git restore -sS .',
	])('denies a flag that git reads differently: %s', (command) => {
		expect(verdict(command)).toContain('destructive git');
	});

	// No terminal is attached, so an interactive mode can only be answered from a pipe.
	test.each([
		"printf '1\\n' | git clean -i",
		'git clean -i',
		'git clean --interactive',
		'yes | git checkout -p',
		'yes | git restore -p',
		'echo . | git restore --pathspec-from-file=-',
		'git ls-files -m | git checkout --pathspec-from-file=-',
	])('denies a command whose target arrives on standard input: %s', (command) => {
		expect(verdict(command)).toContain('destructive git');
	});

	test.each([
		`git restore ${root}`,
		`git checkout -- ${root}`,
		'x=it; g$x reset --hard',
		'x=; git$x reset --hard',
		'x=it; g${x} reset --hard',
		'echo reset --hard | xargs.exe git',
		'x=xargs; echo reset --hard | $x git',
		'echo --hard | xargs git -C . reset',
		'git ls-files -m | xargs git -C . checkout --',
		'find . -maxdepth 0 -exec git checkout {} +',
		'find . -maxdepth 0 -exec git restore -- {} +',
		'find . -maxdepth 0 -execdir git checkout {} +',
		'git config clean.requireForce false; git clean',
		'git config --global clean.requireForce false',
		String.raw`git -c clean.requireF\orce=false clean`,
		'git -c clean.require""Force=false clean',
		'git diff | git apply -R',
		'git diff > p.patch; git apply -R p.patch',
		'git rm -rf .',
		'git archive HEAD | tar -xf -',
	])('denies %s', (command) => {
		expect(verdict(command)).toContain('destructive git');
	});

	// A destructive command handed to something else as one quoted word.
	test.each([
		"env -S 'git reset --hard'",
		`awk 'BEGIN{system("git reset --hard")}'`,
		`node -e 'require("child_process").execSync("git reset --hard")'`,
		`bun -e 'Bun.spawnSync({cmd:["git","reset","--hard"]})'`,
		`python -c 'import os; os.system("git reset --hard")'`,
		'pwsh -c "git reset --hard"',
		`"bash" -c 'git reset --hard'`,
		"bash.exe -c 'git reset --hard'",
		"sh -ec 'git reset --hard'",
		"bash --norc -c 'git reset --hard'",
		`"eval" 'git reset --hard'`,
		"trap 'git reset --hard' EXIT",
	])('denies %s', (command) => {
		expect(verdict(command)).not.toBeNull();
	});

	test.each([
		'git status 2>&1',
		'git log > out.txt',
		'git diff 2>&1 | head -20',
		'git clean -n -- build',
		'git clean -nf',
		'git clean -fn',
		'git restore -S .',
		'git checkout -b feature',
		'git checkout -b fix-2 main',
		'git switch -c topic',
		'git apply fix.patch',
		'git rm old.txt',
		'git rm -r --cached .',
		'git archive -o out.zip HEAD',
		'git archive -o x.tar HEAD; tar -tf x.tar',
		'git ls-files | xargs git add',
		"find . -name '*.ts' -exec git add {} +",
		'd=sub; ls $d',
		'f=a.ts; cat src/$f',
		'for f in a b; do cp src/$f dst/$f; done',
		'grep -rn "git reset --hard" docs',
		"rg 'git clean -fd' src",
		'git commit -m "revert: undo git reset --hard guidance"',
		'bun test -t "resets the tree"',
		'node -e "console.log(1 + 1)"',
	])('allows %s', (command) => {
		expect(verdict(command)).toBeNull();
	});

	// The last of `--cached` and `--no-cached` wins, so `--cached` alone does not make an rm safe
	// (native-agent-backend clause 28, Phillip #16789). Each deleted files and an edit in a
	// throwaway repository.
	test.each([
		'git rm --cached --no-cached -rf .',
		'git rm --no-cached --cached --no-cached -rf .',
		'git rm --cached --no-ca -rf .',
	])('denies a whole-tree rm whose --cached is negated: %s', (command) => {
		expect(verdict(command)).toContain('destructive git');
	});

	// Bash keeps a backslash inside quotes, and Git for Windows reads it as a separator.
	test.each([
		"git restore 'src\\..'",
		'git restore "src\\.."',
		"git checkout -- 'src\\..'",
		"git rm -rf 'src\\..'",
		"git restore '.\\src\\..'",
		'git restore src\\..',
		'git restore src\\\\..',
		'git checkout -- src\\\\..',
		'git restore .\\\\src\\\\..',
	])('denies a quoted Windows pathspec that reaches the root: %s', (command) => {
		expect(verdict(command)).toContain('destructive git');
	});

	// A word with a quoted span still has its unquoted backslashes dropped by bash (Morticia, eaa82f00).
	test.each(["git reset --ha\\rd''", "git re\\set'' --hard", "g\\it'' reset --hard"])(
		'denies an escape in a word that also has a quoted span: %s',
		(command) => {
			expect(verdict(command)).toContain('destructive git');
		},
	);

	// destructive-git-judged-per-word: bash drops the unquoted backslash in the subcommand and keeps
	// the quoted one in the pathspec, so neither all-dropped nor all-kept is the command it runs.
	test.each([
		"git re\\store 'src\\..'",
		'git rest\\ore src\\\\..',
		"git check\\out -- 'src\\..'",
		"git r\\m -rf 'src\\..'",
		'git re\\store "src\\.."',
	])('denies a command that needs bash’s reading of each word: %s', (command) => {
		expect(verdict(command)).toContain('destructive git');
	});

	test.each(["git restore 'src\\x.ts'", 'git restore src\\\\x.ts'])(
		'allows a Windows pathspec that stays in the tree: %s',
		(command) => {
			expect(verdict(command)).toBeNull();
		},
	);

	test.each(['git rm --no-cached --cached -rf .', 'git rm --cach -r .'])(
		'allows a whole-tree rm that ends with --cached on: %s',
		(command) => {
			expect(verdict(command)).toBeNull();
		},
	);

	// Bash expands a variable the command bound itself, and splits an unquoted value into words.
	// Each of these returned null on c610f56f, and the reset, checkout and clean forms discarded
	// work in a disposable repository.
	test.each([
		"x='git reset --hard'; $x",
		'x="git reset"; $x --hard',
		"x='git checkout -- .'; ${x}",
		"x='git clean -fd'; $x",
		'x="git push --force"; $x',
		"d='. reset --hard'; git -C $d",
		"c='a.b=1 reset --hard'; git -c $c",
		'a=clean.require; b=Force=false; git -c "$a$b" clean -d',
		'x=reForce; git -c clean.requi$x=false clean -d',
		'x=reForce; GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=clean.requi$x GIT_CONFIG_VALUE_0=false git clean -d',
		'a=reset; b=$a; git $b --hard',
		// A fixed four-round limit left `git -C $a` here for the -C exemption (Roger, 0350aece).
		'a=". reset --hard"; b=$a; c=$b; d=$c; e=$d; git -C $e',
		'a=". reset --hard"; b=$a; c=$b; d=$c; e=$d; f=$e; g=$f; h=$g; git -C $h',
		// A cycle never resolves, so the command can't be judged and is refused.
		'a=$b; b=$a; git -C $a status',
		// Nine values read twice are 81 readings, past the 64 judged, so it is refused unread.
		'a=1; a=2; a=3; a=4; a=5; a=6; a=7; a=8; a=9; git -C $a$a status',
	])('denies a destructive command spelled through a variable it binds: %j', (command) => {
		expect(verdict(command)).toContain('destructive git');
	});

	test('denies a command that re-splits values with IFS', () => {
		expect(verdict('IFS=,; x=git,reset,--hard; $x')).toContain('assigns IFS');
	});

	test.each([
		'c=ls; $c',
		'g=git; $g status',
		'd=sub; git -C "$d" status',
		'a=sub; b=$a; c=$b; d=$c; e=$d; f=$e; git -C "$f" status',
	])('allows a bound variable that runs nothing destructive: %j', (command) => {
		expect(verdict(command)).toBeNull();
	});
});
