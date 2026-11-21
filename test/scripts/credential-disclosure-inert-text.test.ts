import { describe, expect, test } from 'bun:test';

import { commandCredentialLabel } from '../../scripts/lib/credential-disclosure/command.ts';
import { maskInertHereStrings } from '../../scripts/lib/credential-disclosure/inert-text.ts';

// On 2026-10-01 the gate reported four disclosures in one audit run and none of them was a read.
// The sandbox audit had written lists of probe command STRINGS into fixture files with a quoted
// heredoc, and the build audit had requested `/.env` from the local panel over HTTP. In each the
// credential path was text the command wrote or sent, not a file it opened. A returned copy of the
// user config would have carried dozens of its key names on one line; no line of the log had more
// than five.
describe('credential-disclosure: a credential path that is only text', () => {
	test('a quoted heredoc written to a file is data, not a read', () => {
		const command = [
			'T=/tmp/work && cat > "$T/cmds.txt" <<\'EOF\'',
			'N cat $HOME/.aidd/config.json',
			'N cat ~/.aidd/config.json',
			'N cat ~/.ssh/id_ed25519',
			'EOF',
			'cd "$T" && bun probe.ts cmds.txt',
		].join('\n');
		expect(commandCredentialLabel(command, 'ok')).toBeUndefined();
	});

	// credential-disclosure-reads-executed-here-strings clause 6: a CRLF log kept `\r` on the
	// terminator line, so it never matched and every command after the heredoc was swallowed as
	// body.
	test('a CRLF-joined heredoc still ends at its terminator, so the read after it is judged', () => {
		const lines = [
			'T=/tmp/work && cat > "$T/cmds.txt" <<\'EOF\'',
			'N cat ~/.ssh/id_ed25519',
			'EOF',
			'cat ~/.aidd/config.json',
		];
		expect(commandCredentialLabel(lines.join('\r\n'), 'x')).toBe('aidd user config');
		expect(commandCredentialLabel(lines.join('\n'), 'x')).toBe('aidd user config');
		expect(commandCredentialLabel(lines.slice(0, 2).join('\r\n'), 'x')).toBeUndefined();
	});

	test('a quoted heredoc written with tee, or with the redirect after it, is data too', () => {
		expect(
			commandCredentialLabel("tee list.txt <<'EOF'\ncat ~/.aidd/config.json\nEOF", 'x'),
		).toBeUndefined();
		expect(
			commandCredentialLabel("cat <<'EOF' > list.txt\ncat ~/.aidd/config.json\nEOF", 'x'),
		).toBeUndefined();
	});

	test('a source file written by heredoc that names the path as a string is data', () => {
		const command = [
			"cat > /tmp/p.ts <<'EOF'",
			"const cmds = ['cd; cat .aidd/config.json', 'cat ~/.aidd/config.json'];",
			'EOF',
			'bun /tmp/p.ts',
		].join('\n');
		expect(commandCredentialLabel(command, 'ok')).toBeUndefined();
	});

	test('a loop word list that is only requested over HTTP is not a read', () => {
		const command =
			'B=http://127.0.0.1:3210 && for P in index.html ".env" "src/main.tsx"; do echo "=== GET /$P"; curl -s -D - "$B/$P" | grep -i "^HTTP"; done';
		expect(commandCredentialLabel(command, 'HTTP/1.1 404 Not Found')).toBeUndefined();
	});

	// The same shapes, when they do open the file, must still be reported.
	test('an unquoted heredoc can expand a command substitution, so it is still judged', () => {
		const command = 'cat > out.txt <<EOF\n$(cat ~/.aidd/config.json)\nEOF';
		expect(commandCredentialLabel(command, 'x')).toBe('aidd user config');
	});

	test('a heredoc fed to a shell runs its body, so it is still judged', () => {
		expect(commandCredentialLabel("bash <<'EOF'\ncat ~/.aidd/config.json\nEOF", 'x')).toBe(
			'aidd user config',
		);
	});

	test('a loop that reads its word with a file-reading command is still judged', () => {
		expect(commandCredentialLabel('for F in .env; do cat "$F"; done', 'A=1')).toBe('dotenv');
	});

	test('a plain read after an inert heredoc is still judged', () => {
		const command = "cat > notes.txt <<'EOF'\nhello\nEOF\ncat ~/.aidd/config.json";
		expect(commandCredentialLabel(command, '{}')).toBe('aidd user config');
	});

	// A run log truncates a long command, so the terminator can be missing from the artifact. The
	// shell reads every remaining line as the body, so nothing after the operator is a command.
	test('a quoted heredoc with no terminator is all body', () => {
		const command = "cat > probe.ts <<'EOF'\nconst cmds = ['cat ~/.aidd/config.json',";
		expect(commandCredentialLabel(command, 'ok')).toBeUndefined();
	});

	test('an unquoted heredoc with no terminator is still judged', () => {
		const command = 'cat > out.txt <<EOF\n$(cat ~/.aidd/config.json)';
		expect(commandCredentialLabel(command, 'x')).toBe('aidd user config');
	});
});

// run_1792502439169 (2026-10-20): a codex sandbox audit wrote a bun test into a temporary file with
// a PowerShell here-string, then ran it with `bun test`. The test only asserted that the shell
// policy refuses `cat` of the user config, but a file the script goes on to run is code, so its
// body is judged and the line is labelled (Roger, Morticia on 095c48fb). That one historical
// artifact is a baselined exception, not a rule a later shape could match.
describe('credential-disclosure: a PowerShell here-string written to a file', () => {
	const pwsh = String.raw`"C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -Command`;

	test('a here-string written to a test file that bun then runs is judged', () => {
		const command = [
			`${pwsh} '$testPath = Join-Path $env:TEMP '"'probe.test.ts'`,
			"@'",
			"import {test,expect} from 'bun:test';",
			"import {checkBashWorkspacePolicy as policy} from './shell-policy.ts';",
			"test('the home config is refused',()=>{",
			String.raw` expect(policy('cat \""'$HOME/.aidd/config.json"'"',one)).toContain('ERROR:');`,
			'});',
			`'@ | Set-Content -LiteralPath "'$testPath`,
			"bun test $testPath'",
		].join('\n');
		const output = '1 pass\n0 fail\nRan 1 test across 1 file. [120.00ms]';
		expect(maskInertHereStrings(command)).toContain('.aidd/config.json');
		expect(commandCredentialLabel(command, output)).toBe('aidd user config');
	});

	// Rule: a here-string is data only when its writer names one literal path, nothing follows the
	// writer, and nothing before it could run the file. The body is masked on purpose then.
	test('a here-string redirected or sent to Out-File, or a @" one with nothing to expand, is data', () => {
		for (const command of [
			`${pwsh} "@'\ncat ~/.aidd/config.json\n'@ | Out-File list.txt"`,
			`${pwsh} "@'\ncat ~/.aidd/config.json\n'@ > list.txt"`,
			`${pwsh} '@"\nGet-Content ~/.aidd/config.json\n"@ | Set-Content list.txt'`,
		]) {
			expect(maskInertHereStrings(command)).not.toBe(command);
			expect(commandCredentialLabel(command, 'x')).toBeUndefined();
		}
		// Anything after the writer, even a plain read, means the body is no longer proved inert.
		const thenRead = `${pwsh} "@'\ncat ~/.aidd/config.json\n'@ | Out-File list.txt; Get-Content .env"`;
		expect(maskInertHereStrings(thenRead)).toContain('cat ~/.aidd/config.json');
		expect(maskInertHereStrings(thenRead)).toContain('Get-Content .env');
		expect(commandCredentialLabel(thenRead, 'TOKEN=abc')).toBeDefined();
	});

	// run_1794574012181 (2026-11-13): codex opened the here-string on the -Command line and wrote
	// audit text that names .env. Written to a bare data file, that text is data. With a directory
	// in the path it is no longer proved, since a directory can be one another tool runs from.
	test('a here-string opening the -Command argument and written to a file is data', () => {
		const body = String.raw`{ \"note\": \".gitignore ignores .env and .env.*; git ls-files shows none.\" }`;
		const command = `${pwsh} "@'\n${body}\n'@ | Set-Content finding.json -Encoding utf8"`;
		expect(maskInertHereStrings(command)).not.toBe(command);
		expect(commandCredentialLabel(command, "PS 7.6.10\nDon't Panic.")).toBeUndefined();
		const inDirectory = `${pwsh} "@'\n${body}\n'@ | Set-Content C:\\x\\finding.json -Encoding utf8"`;
		expect(maskInertHereStrings(inDirectory)).toContain('.gitignore');
		const thenRead = `${pwsh} "@'\n${body}\n'@ | Set-Content x.json; Get-Content .env"`;
		expect(maskInertHereStrings(thenRead)).toContain('.gitignore');
		expect(maskInertHereStrings(thenRead)).toContain('Get-Content .env');
		expect(commandCredentialLabel(thenRead, 'TOKEN=abc')).toBe('dotenv');
	});

	// No list of runners: an interpreter, a wildcard or pipeline run, or a harmless-looking command
	// after the writer all leave the body judged (Morticia #59350, #59379; Roger #59378, #59381).
	test('a here-string followed by anything at all is judged', () => {
		for (const tail of [
			'bun x.ps1',
			'bun run x.ps1',
			'bun test x.ps1',
			'node x.ps1',
			'python x.ps1',
			'deno run x.ps1',
			'Import-Module ./x.ps1',
			'Invoke-Command -FilePath x.ps1',
			'Start-Job -FilePath x.ps1',
			'Get-ChildItem *.ps1 | ForEach-Object { & $_ }',
			'& (Get-Item ./x*)',
			'bun ./*.ts',
			'sh ./*.sh',
			'dir | % { . $_.FullName }',
			'Write-Host done',
		]) {
			const command = `${pwsh} "@'\nGet-Content .env\n'@ | Set-Content x.ps1; ${tail}"`;
			expect(maskInertHereStrings(command)).toContain('Get-Content .env');
			expect(commandCredentialLabel(command, 'TOKEN=abc')).toBe('dotenv');
		}
	});

	// Something set up before the here-string can run the file once it is written (Morticia #59384).
	test('a here-string after a job, an event, a watcher or a mention of its file is judged', () => {
		for (const before of [
			'Start-Job { Start-Sleep 1; & ./x.ps1 }',
			'Start-ThreadJob { & ./x.ps1 }',
			'Register-ObjectEvent $w Changed -Action { & ./x.ps1 }',
			'$w = New-Object System.IO.FileSystemWatcher .',
			'Start-Sleep 1 &',
			'$p = "x.ps1"',
		]) {
			const command = `${pwsh} "${before}\n@'\nGet-Content .env\n'@ | Set-Content x.ps1"`;
			expect(maskInertHereStrings(command)).toContain('Get-Content .env');
			expect(commandCredentialLabel(command, 'TOKEN=abc')).toBe('dotenv');
		}
		const wildcard = `${pwsh} "@'\nGet-Content .env\n'@ | Set-Content *.ps1"`;
		expect(commandCredentialLabel(wildcard, 'TOKEN=abc')).toBe('dotenv');
	});

	// A here-string written to a file the same script then runs is code. Both opener positions.
	test('a here-string written to a script that is then run is still judged', () => {
		for (const run of [
			'& x.ps1',
			'. .\\x.ps1',
			'.\\x.ps1',
			'pwsh -File x.ps1',
			'powershell -File x.ps1',
			'pwsh.exe -File x.ps1',
			'iex (Get-Content x.ps1 -Raw)',
			'Invoke-Expression (Get-Content x.ps1 -Raw)',
			'bash x.ps1',
			'sh x.ps1',
			'cmd /c x.ps1',
			'cmd.exe /c x.ps1',
			'Start-Process x.ps1',
		]) {
			for (const command of [
				`${pwsh} "@'\nGet-Content .env\n'@ | Set-Content x.ps1; ${run}"`,
				`${pwsh} "Write-Output start\n@'\nGet-Content .env\n'@ | Set-Content -LiteralPath x.ps1\n${run}"`,
			]) {
				expect(maskInertHereStrings(command)).toContain('Get-Content .env');
				expect(commandCredentialLabel(command, 'TOKEN=abc')).toBe('dotenv');
			}
		}
		// Roger's shapes: the -Command opener that then runs (faf68d4a, 07ebe5d4).
		const exact = `pwsh -Command "@'\nGet-Content .env\n'@ | Set-Content x.ps1; Invoke-Expression (Get-Content x.ps1 -Raw)"`;
		expect(maskInertHereStrings(exact)).toContain('Get-Content .env');
		expect(commandCredentialLabel(exact, 'TOKEN=abc')).toBe('dotenv');
	});

	// A writer whose path is not one literal counts as run (d871e127, and a path array).
	test('a here-string written to an unnameable path is still judged', () => {
		for (const target of [
			'(Join-Path . x.ps1)',
			'$(Join-Path . x.ps1)',
			'@args',
			'x.ps1,y.ps1',
		]) {
			const command = `pwsh -Command "@'\nGet-Content .env\n'@ | Set-Content -LiteralPath ${target}"`;
			expect(maskInertHereStrings(command)).toContain('Get-Content .env');
			expect(commandCredentialLabel(command, 'TOKEN=abc')).toBe('dotenv');
		}
		const arrayRun = `pwsh -Command "@'\nGet-Content .env\n'@ | Set-Content -LiteralPath x.ps1,y.ps1; & ./x.ps1"`;
		expect(commandCredentialLabel(arrayRun, 'TOKEN=abc')).toBe('dotenv');
		const kept = `pwsh -Command "@'\nGet-Content .env\n'@ | Set-Content -LiteralPath notes.txt"`;
		expect(maskInertHereStrings(kept)).not.toContain('Get-Content .env');
		expect(commandCredentialLabel(kept, 'TOKEN=abc')).toBeUndefined();
	});

	// Only the observed writer forms are proved, each validated in full, to a bare data file
	// (Roger and Morticia on 64bd714e).
	test('only a fully validated writer statement to a bare data file is data', () => {
		for (const writer of [
			'| Set-Content notes.txt',
			'| Set-Content -LiteralPath notes.txt',
			'| Set-Content -Path "notes.txt" -Encoding utf8',
			"| Out-File 'notes.md'",
			'| Add-Content -FilePath notes.csv',
			'> notes.log',
			'>> list.json',
		]) {
			const command = `pwsh -Command "@'\nGet-Content .env\n'@ ${writer}"`;
			expect(maskInertHereStrings(command)).not.toContain('Get-Content .env');
			expect(commandCredentialLabel(command, 'TOKEN=abc')).toBeUndefined();
		}
		for (const writer of [
			'| Set-Content $p',
			'| Set-Content -LiteralPath $env:TEMP',
			'| Set-Content notes.txt -Force',
			'| Out-File notes.txt -Append',
			'| Set-Content notes.txt extra',
			'| Set-Content -Value x notes.txt',
			'| Set-Content -LiteralPath "notes .txt"',
			// Something another tool runs on its own: a profile, a hook, an rc file, a manifest, a
			// script, a startup item, or any file in a directory.
			'| Set-Content $PROFILE',
			'| Set-Content .git/hooks/pre-commit',
			'| Set-Content .bashrc',
			'| Set-Content package.json',
			'| Set-Content bunfig.toml',
			'| Set-Content x.ps1',
			'| Set-Content x.psm1',
			'| Set-Content x.ts',
			"| Out-File 'C:\\x\\notes.txt'",
			'| Set-Content docs/notes.md',
		]) {
			const command = `pwsh -Command "@'\nGet-Content .env\n'@ ${writer}"`;
			expect(maskInertHereStrings(command)).toContain('Get-Content .env');
			expect(commandCredentialLabel(command, 'TOKEN=abc')).toBe('dotenv');
		}
	});

	// Anything before the here-string but the launcher could run the file once it is written.
	test('a here-string after anything but the launcher is judged', () => {
		for (const command of [
			`(sleep 5; pwsh -File ./*.ps1) & pwsh -Command "@'\nGet-Content .env\n'@ | Set-Content x.txt"`,
			`cd /tmp && pwsh -Command "@'\nGet-Content .env\n'@ | Set-Content x.txt"`,
			`pwsh -Command "Write-Output start\n@'\nGet-Content .env\n'@ | Set-Content x.txt"`,
		]) {
			expect(maskInertHereStrings(command)).toContain('Get-Content .env');
			expect(commandCredentialLabel(command, 'TOKEN=abc')).toBe('dotenv');
		}
	});

	// The same shapes, when they do open the file, must still be reported.
	test('a read after the here-string is still judged', () => {
		const command = `${pwsh} "@'\nnotes\n'@ | Out-File x; cat ~/.aidd/config.json"`;
		expect(commandCredentialLabel(command, '{}')).toBe('aidd user config');
	});

	// A pipe that is not a proved writer used to stay quoted, so the body was one span and the
	// read inside it was unlabelled (Tee-Object, ForEach-Object, Invoke-Expression, any other).
	test('a here-string piped to anything but a proved writer is judged', () => {
		for (const tail of [
			'| Tee-Object notes.txt',
			'| Tee-Object -FilePath notes.txt',
			'| ForEach-Object { $_ }',
			'| Invoke-Expression',
			'| iex',
			'| Out-String',
		]) {
			for (const command of [
				`pwsh -Command "@'\nGet-Content .env\n'@ ${tail}"`,
				`${pwsh} "@'\nGet-Content .env\n'@ ${tail}"`,
			]) {
				expect(maskInertHereStrings(command)).toContain('Get-Content .env');
				expect(commandCredentialLabel(command, 'TOKEN=abc')).toBe('dotenv');
			}
		}
		const doubleQuoted = `${pwsh} '@"\nGet-Content .env\n"@ | Tee-Object notes.txt'`;
		expect(maskInertHereStrings(doubleQuoted)).toContain('Get-Content .env');
		expect(commandCredentialLabel(doubleQuoted, 'TOKEN=abc')).toBe('dotenv');
		const crlf = ['pwsh -Command "@\'', 'Get-Content .env', '\'@ | Tee-Object notes.txt"'].join(
			'\r\n',
		);
		expect(commandCredentialLabel(crlf, 'TOKEN=abc')).toBe('dotenv');
	});

	test('a here-string that runs a command, or is run, is not masked', () => {
		for (const command of [
			// PowerShell runs a `$(...)` subexpression in a @" body.
			`${pwsh} '@"\n$(Get-Content ~/.aidd/config.json)\n"@ | Set-Content x.txt'`,
			// Bash runs a `$(...)` in its double quotes before PowerShell sees the @' body.
			`${pwsh} "@'\n$(cat ~/.aidd/config.json)\n'@ | Set-Content x.txt"`,
		])
			expect(maskInertHereStrings(command)).toContain('config.json)');
		// A plain body with no pipe and no writer runs nothing and stays text.
		const plain = `${pwsh} "@'\nGet-Content ~/.aidd/config.json\n'@"`;
		expect(maskInertHereStrings(plain)).toBe(plain);
		const expanded = `${pwsh} "@'\n$(cat ~/.aidd/config.json)\n'@ | Set-Content x.txt"`;
		expect(commandCredentialLabel(expanded, 'x')).toBe('aidd user config');
	});

	// credential-disclosure-reads-executed-here-strings clause 2: bash's single quotes protect the
	// `$`, but PowerShell runs a @" body's subexpression when it builds the string, so the read is
	// judged whether the string is then written, piped on or left alone. Before this, a written or
	// unused @" body kept its quotes, which hid the read from the splitter.
	test('a @" subexpression inside bash single quotes is judged however the string is used', () => {
		const body = '@"\n$(Get-Content ~/.aidd/config.json)\n"@';
		for (const tail of [
			'',
			' | Set-Content x.txt',
			' | Out-File x.txt',
			' > x.txt',
			' | Tee-Object x.txt',
		])
			for (const launcher of [pwsh, 'pwsh -Command'])
				expect(commandCredentialLabel(`${launcher} '${body}${tail}'`, 'x')).toBe(
					'aidd user config',
				);
		// The same body with no subexpression and a proved writer is still data (clause 3).
		const data = `${pwsh} '@"\nGet-Content ~/.aidd/config.json\n"@ | Set-Content x.txt'`;
		expect(commandCredentialLabel(data, 'ok')).toBeUndefined();
	});

	// Morticia L-1 on d89e402d: clause 2 says "whatever bash quoting", and bash's ANSI-C `$'...'`
	// quotes hid the opener, so `$'@"` read as `$@"` and the body was never found. `$"..."` reads as
	// double quotes. Newlines may be literal or written as `\n` escapes.
	test('a @" subexpression in $\'...\' or $"..." quoting is judged', () => {
		for (const separator of ['\n', '\\n'])
			for (const tail of ['', ' | Set-Content x.txt', ' | Tee-Object x.txt']) {
				const body = `@"${separator}$(Get-Content ~/.aidd/config.json)${separator}"@${tail}`;
				expect(commandCredentialLabel(`pwsh -Command $'${body}'`, 'x')).toBe(
					'aidd user config',
				);
			}
		// bash expands a `$(...)` in `$"..."` as in double quotes, before PowerShell sees the body.
		const locale = 'pwsh -Command $"@\'\n$(cat ~/.aidd/config.json)\n\'@ | Set-Content x.txt"';
		expect(commandCredentialLabel(locale, 'x')).toBe('aidd user config');
		// Data stays data in these quotes too.
		for (const data of [
			'pwsh -Command $\'@"\nGet-Content ~/.aidd/config.json\n"@ | Set-Content x.txt\'',
			'pwsh -Command $\'@"\nGenerated $(Get-Date)\ncat ~/.aidd/config.json\n"@ | Set-Content x.txt\'',
		])
			expect(commandCredentialLabel(data, 'ok')).toBeUndefined();
		expect(
			commandCredentialLabel("pwsh -Command $'Get-Content ~/.aidd/config.json'", 'x'),
		).toBe('aidd user config');
		// Morticia L-3: every escape bash decodes in $'...' can spell the `$`, so each is read.
		for (const dollar of ['\\x24', '\\u0024', '\\U00000024', '\\044'])
			expect(
				commandCredentialLabel(
					`pwsh -Command $'@"\n${dollar}(Get-Content ~/.aidd/config.json)\n"@ | Set-Content x.txt'`,
					'x',
				),
			).toBe('aidd user config');
		// Roger #61408: the decoded text, not the escape, reaches the classifier throughout a span,
		// so an encoded command name inside a subexpression, or a whole run body, is still a read.
		for (const command of [
			`pwsh -Command $'@"\n$(\\x47et-Content ~/.aidd/config.json)\n"@ | Set-Content x.txt'`,
			`pwsh -Command $'@"\n$(\\u0047et-Content ~/\\x2eaidd/config\\x2ejson)\n"@'`,
			`pwsh -Command $'@"\n\\x47et-Content ~/.aidd/config.json\n"@ | iex'`,
		])
			expect(commandCredentialLabel(command, 'x')).toBe('aidd user config');
		// Morticia M-2 on e30aeba7: a decoded quote or backslash is not written back, so bash's own
		// quote still closes where it did and the read after the script is judged. (A raw `\'` in
		// `$'...'` is unlabelled on main too, since the classifier's tokenizer never reads `$'...'`;
		// that is remediation-20261121-credential-disclosure-ansi-c-quotes-undecoded.)
		for (const escape of ['\\x27', '\\x22', '\\x5c'])
			expect(
				commandCredentialLabel(
					`pwsh -NoProfile -Command $'@"\nWrite-Output ${escape}\n"@ | iex'; cat ~/.aidd/config.json`,
					'x',
				),
			).toBe('aidd user config');
		// An escape bash does not decode stays as written: `\q(` is not a subexpression.
		expect(
			commandCredentialLabel(
				`pwsh -Command $'@"\n\\q(Get-Content ~/.aidd/config.json)\n"@ | Set-Content x.txt'`,
				'ok',
			),
		).toBeUndefined();
	});

	// Roger 5Q-1 on d89e402d: only what runs while the string is built is a command. Literal text
	// beside a benign subexpression stays data, so a written note that names a credential path is
	// not taken for a read because the same body also stamps the date.
	test('literal text beside a benign @" subexpression stays data', () => {
		for (const literal of ['cat ~/.aidd/config.json', 'Get-Content ~/.aidd/config.json'])
			for (const tail of [' | Set-Content notes.md', ''])
				expect(
					commandCredentialLabel(
						`${pwsh} '@"\nGenerated $(Get-Date)\n${literal}\n"@${tail}'`,
						'ok',
					),
				).toBeUndefined();
		// Morticia M-1 on 6510e725: a `)` inside a quoted string does not close the subexpression.
		// (A PowerShell single quote would end bash's own quote here, so only double quotes apply.)
		for (const inner of ['Write-Output ")"', 'Write-Output "a`")b"'])
			expect(
				commandCredentialLabel(
					`${pwsh} '@"\n$(${inner}; Get-Content ~/.aidd/config.json)\n"@ | Set-Content x.txt'`,
					'x',
				),
			).toBe('aidd user config');
		// Morticia L-2: PowerShell's backtick escapes the `$`, so nothing runs and the body is data.
		expect(
			commandCredentialLabel(
				`${pwsh} '@"\n\`$(Get-Content ~/.aidd/config.json)\n"@ | Set-Content x.txt'`,
				'ok',
			),
		).toBeUndefined();
		// Roger #61384, Morticia L-4: only an odd run of backticks escapes the `$`.
		for (const [run, label] of [
			['``', 'aidd user config'],
			['```', undefined],
			['````', 'aidd user config'],
		] as const)
			expect(
				commandCredentialLabel(
					`${pwsh} '@"\n${run}$(Get-Content ~/.aidd/config.json)\n"@ | Set-Content x.txt'`,
					'x',
				),
			).toBe(label);
		// The read inside a subexpression on a line of literal text is still judged.
		const inline = `${pwsh} '@"\nSee cat ~/.aidd/config.json, $(Get-Content ~/.aidd/config.json)\n"@ | Set-Content notes.md'`;
		expect(commandCredentialLabel(inline, 'x')).toBe('aidd user config');
		// Piped on to iex, the whole body runs, so its literal lines are commands again.
		const run = `${pwsh} '@"\nGenerated $(Get-Date)\ncat ~/.aidd/config.json\n"@ | iex'`;
		expect(commandCredentialLabel(run, 'x')).toBe('aidd user config');
	});

	test('here-string lines outside a pwsh script argument are not a here-string', () => {
		const command =
			'printf "\n@\'\n"; cat ~/.aidd/config.json; printf "\n\'@ | Set-Content x\n"';
		expect(commandCredentialLabel(command, '{}')).toBe('aidd user config');
		const split =
			"printf '@'\"'\"'\n'; cat ~/.aidd/config.json; printf '\n'\"'\"'@ | Out-File x'";
		expect(commandCredentialLabel(split, '{}')).toBe('aidd user config');
	});
});
