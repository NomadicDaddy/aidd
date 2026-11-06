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
});
