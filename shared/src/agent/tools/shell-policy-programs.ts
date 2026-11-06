/**
 * Programs an agent's bash command may not run, wherever they sit in command position.
 *
 * - Windows PowerShell (`powershell`, `powershell.exe`, the `powershell_ise` host) is forbidden
 *   fleet-wide (Phillip #36869, #36978); PowerShell 7 is `pwsh`.
 * - Launchers (`start`, `cygstart`, `conhost`, `wt`, `explorer`, `rundll32`, `runas`) start another
 *   program from their arguments, and every rule for parsing those arguments met a form it didn't
 *   expect (Morticia #37035, #37039; Roger #37036; Steward #37038, #37041). An agent runs programs
 *   directly, so a launcher is refused outright.
 *
 * This list can't be complete, because almost any Windows program can start another. The guard
 * stops the forms an agent would plausibly type; it is not a security boundary against a
 * determined one (Steward #37041).
 *
 * Two readings, because either alone misses a case. The literal one reads each simple command's
 * words as written, so it holds even where the command can't be expanded. The expanded one judges
 * the values bash will pass, so `P=powershell; "$P" x.ps1` is caught (Roger #37009), and so is a
 * backslash path, whose backslashes the literal word splitter drops. Expansion denies any
 * reference it can't resolve, so a command word the policy can't see is refused by that check,
 * never passed here.
 */
import { expandShellTokens } from './shell-policy-expansion.ts';
import { commandPositions, wordsOf } from './shell-policy-shells.ts';
import { shellStructure } from './shell-policy-structure.ts';
import { scanShell } from './shell-policy-tokens.ts';

const SEPARATOR = /[;|&()\n`]/;
const LAUNCHERS = new Set(['conhost', 'cygstart', 'explorer', 'runas', 'rundll32', 'start', 'wt']);

/**
 * Windows PowerShell or its ISE host, by name at the end of a word. A suffix, not the last path
 * part, because the word splitter drops backslashes: `"C:\…\v1.0\powershell.exe"` arrives as
 * `C:…v1.0powershell.exe` (Morticia #37029 L-1).
 */
function isWindowsPowerShell(word: string): boolean {
	// An assignment (`P=powershell`) sits in command position but runs nothing.
	if (word.includes('=')) return false;
	return /(?:^|[^a-z_])powershell(?:_ise)?(?:\.exe)?$/.test(word.toLowerCase());
}

/** A launcher by its last path part, so `/c/Windows/explorer.exe` counts as `explorer`. */
function launcherName(word: string): string | undefined {
	if (word.includes('=')) return undefined;
	const name = (word.split(/[\\/]/).pop() ?? word).toLowerCase().replace(/\.exe$/, '');
	return LAUNCHERS.has(name) ? name : undefined;
}

/** Each simple command's words as written. A quoted separator only makes this stricter. */
function literalCommands(command: string): string[][] {
	return command.split(SEPARATOR).map((segment) => wordsOf(segment));
}

/**
 * The words bash will pass, one simple command at a time: each expanded value goes to the simple
 * command its source token sits in.
 */
function expandedCommands(command: string): string[][] {
	const scan = scanShell(command);
	const expansion = expandShellTokens(scan.tokens, shellStructure(scan.tokens, scan.gap));
	if ('error' in expansion) return [];
	let segment = 0;
	const segmentOf = scan.tokens.map((token, index) =>
		index > 0 && SEPARATOR.test(token.gap) ? (segment += 1) : segment,
	);
	const commands = new Map<number, string[]>();
	expansion.tokens.forEach((value, index) => {
		const id = segmentOf[expansion.origins[index] ?? -1] ?? -1;
		commands.set(id, [...(commands.get(id) ?? []), value]);
	});
	return [...commands.values()];
}

/** The first word in command position, under either reading, that the test accepts. */
function findCommandWord(command: string, test: (word: string) => boolean): string | undefined {
	for (const words of [...literalCommands(command), ...expandedCommands(command)]) {
		for (const index of commandPositions(words)) {
			const word = words[index] as string;
			if (test(word)) return word;
		}
	}
	return undefined;
}

export function invokesWindowsPowerShell(command: string): boolean {
	return findCommandWord(command, isWindowsPowerShell) !== undefined;
}

/** The launcher a command runs, by name, if any. */
export function invokedLauncher(command: string): string | undefined {
	const word = findCommandWord(command, (candidate) => launcherName(candidate) !== undefined);
	return word === undefined ? undefined : launcherName(word);
}
