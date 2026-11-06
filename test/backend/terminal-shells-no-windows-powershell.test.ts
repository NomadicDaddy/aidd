import { describe, expect, test } from 'bun:test';

import { detectShells } from '../../backend/src/services/terminal/shellDetection.ts';

// Phillip forbids Windows PowerShell (powershell.exe) fleet-wide; PowerShell 7 is pwsh. The panel's
// terminal picker used to offer it after pwsh. powershell.exe ships with every Windows install, so
// on Windows this fails on the old code, which found it on PATH and listed it.
describe('terminal shell picker - Windows PowerShell is never offered', () => {
	test.skipIf(process.platform !== 'win32')('lists no powershell.exe entry', () => {
		const offered = detectShells();
		expect(offered.some((shell) => shell.id === 'powershell')).toBe(false);
		expect(offered.some((shell) => /(^|[\\/])powershell\.exe$/i.test(shell.path))).toBe(false);
	});

	test.skipIf(process.platform !== 'win32')(
		'still offers pwsh, first, when it is installed',
		() => {
			const pwsh = Bun.which('pwsh');
			const offered = detectShells();
			if (pwsh === null) {
				expect(offered.some((shell) => shell.id === 'pwsh')).toBe(false);
				return;
			}
			expect(offered[0]?.id).toBe('pwsh');
			expect(offered[0]?.path).toBe(pwsh);
		},
	);
});
