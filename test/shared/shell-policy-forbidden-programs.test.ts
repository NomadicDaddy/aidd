import { describe, expect, test } from 'bun:test';

import { checkBashWorkspacePolicy } from '../../shared/src/agent/tools/shell-policy';

// Phillip forbids Windows PowerShell (powershell.exe) fleet-wide; PowerShell 7 is pwsh. The policy
// used to refuse only `powershell -Command …` and let its documented script-file form through, so
// `powershell scripts/x.ps1` ran powershell.exe. It is now refused in every form.
describe('shell workspace policy - Windows PowerShell is refused outright', () => {
	const cwd = '/workspace/project';
	const verdict = (command: string) => checkBashWorkspacePolicy(command, cwd);
	const REASON = /runs Windows PowerShell \(powershell\.exe\)/;

	test.each([
		'powershell scripts/x.ps1',
		'powershell.exe scripts/x.ps1',
		'POWERSHELL.EXE -File scripts/x.ps1',
		'PowerShell -NoProfile -File scripts/x.ps1',
		'powershell -Command Get-Date',
		'powershell',
		'echo start && powershell scripts/x.ps1',
		'ls; powershell.exe scripts/x.ps1',
		'timeout 5 powershell scripts/x.ps1',
		'env FOO=1 powershell scripts/x.ps1',
		'(powershell scripts/x.ps1)',
		'./tools/powershell.exe scripts/x.ps1',
	])('refuses %p', (command) => {
		expect(verdict(command)).toMatch(REASON);
	});

	test.each([
		'pwsh scripts/x.ps1',
		'pwsh -NoProfile -File scripts/x.ps1',
		'pwsh.exe -File scripts/x.ps1',
		'echo powershell',
		'grep -n powershell docs/notes.md',
	])('does not refuse %p as Windows PowerShell', (command) => {
		expect(verdict(command) ?? '').not.toMatch(REASON);
	});

	// Roger #37009: a command word set through a variable has no literal `powershell` in it, but
	// bash runs what it expands to. Judged by static expansion, the same as the path checks.
	test.each([
		'P=powershell; "$P" scripts/x.ps1',
		'P=powershell; $P scripts/x.ps1',
		'P=powershell.exe; ${P} -File scripts/x.ps1',
		'P=POWERSHELL; "$P" scripts/x.ps1',
		'P=powershell && timeout 5 $P scripts/x.ps1',
		'D=tools; "$D/powershell.exe" scripts/x.ps1',
		'P=powershell; ls; "$P" scripts/x.ps1',
	])('refuses %p, where a variable expands to Windows PowerShell', (command) => {
		expect(verdict(command)).toMatch(REASON);
	});

	// Morticia #37029: the ISE is Windows PowerShell's own host, and a quoted backslash path arrives
	// at the literal reading with its backslashes dropped.
	test.each([
		'powershell_ise scripts/x.ps1',
		'powershell_ise.exe scripts/x.ps1',
		String.raw`"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe" scripts/x.ps1`,
	])('refuses %p, the ISE host or a backslash path', (command) => {
		expect(verdict(command)).toMatch(REASON);
	});

	test.each([
		'P=pwsh; "$P" scripts/x.ps1',
		'P=powershell; echo "$P"',
		'P=powershell; grep -n "$P" docs/notes.md',
	])('does not refuse %p as Windows PowerShell', (command) => {
		expect(verdict(command) ?? '').not.toMatch(REASON);
	});
});

// Steward #37038, #37041: every rule for parsing a launcher's arguments met a form it didn't
// expect (a title, a switch, /D), so launchers are refused outright. The list stops the forms an
// agent would plausibly type; it is not a security boundary against a determined one.
describe('shell workspace policy - launchers are refused outright', () => {
	const cwd = '/workspace/project';
	const verdict = (command: string) => checkBashWorkspacePolicy(command, cwd);
	const LAUNCHER = /runs a program through (\w+), which is not allowed; run the program directly/;

	test.each([
		['start powershell -File scripts/x.ps1', 'start'],
		['start "a b" powershell -File scripts/x.ps1', 'start'],
		['start "powershell" pwsh scripts/x.ps1', 'start'],
		['start /D scripts pwsh x.ps1', 'start'],
		['cygstart -a open powershell scripts/x.ps1', 'cygstart'],
		['conhost powershell scripts/x.ps1', 'conhost'],
		['wt powershell scripts/x.ps1', 'wt'],
		['explorer.exe scripts', 'explorer'],
		['rundll32 shell32.dll,ShellExec_RunDLL powershell', 'rundll32'],
		['runas /user:x powershell', 'runas'],
		['env FOO=1 start pwsh scripts/x.ps1', 'start'],
		['ls; timeout 5 conhost pwsh scripts/x.ps1', 'conhost'],
		['L=start; $L pwsh scripts/x.ps1', 'start'],
		['T="a b"; start "$T" powershell scripts/x.ps1', 'start'],
		[String.raw`"C:\Windows\explorer.exe" scripts`, 'explorer'],
		['/c/Windows/System32/conhost.exe pwsh', 'conhost'],
	])('refuses %p, through %s', (command, launcher) => {
		expect(verdict(command)?.match(LAUNCHER)?.[1]).toBe(launcher);
	});

	test.each([
		'pwsh -NoProfile -File scripts/x.ps1',
		'bun run start',
		'npm start',
		'git log --oneline -1',
		'echo start explorer wt',
		'grep -n runas docs/notes.md',
	])('does not refuse %p as a launcher', (command) => {
		expect(verdict(command) ?? '').not.toMatch(LAUNCHER);
	});
});
