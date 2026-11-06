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

	// Morticia #37029: launchers run the program named after them, and the ISE is Windows
	// PowerShell's own host. A quoted backslash path arrives with its backslashes dropped.
	test.each([
		'start powershell -File scripts/x.ps1',
		'start "" powershell -File scripts/x.ps1',
		'start /B powershell scripts/x.ps1',
		'cygstart powershell scripts/x.ps1',
		'powershell_ise scripts/x.ps1',
		'powershell_ise.exe scripts/x.ps1',
		'"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" scripts/x.ps1',
		'P=powershell; start "$P" scripts/x.ps1',
	])('refuses %p, a launched or ISE Windows PowerShell', (command) => {
		expect(verdict(command)).toMatch(REASON);
	});

	test.each([
		'start pwsh scripts/x.ps1',
		'P=pwsh; "$P" scripts/x.ps1',
		'P=powershell; echo "$P"',
		'P=powershell; grep -n "$P" docs/notes.md',
	])('does not refuse %p as Windows PowerShell', (command) => {
		expect(verdict(command) ?? '').not.toMatch(REASON);
	});
});
