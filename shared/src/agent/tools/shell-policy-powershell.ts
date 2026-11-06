/**
 * Windows PowerShell (`powershell`, `powershell.exe`) is forbidden fleet-wide (Phillip #36869,
 * #36978); PowerShell 7 is `pwsh`. A command is refused when any simple command would run it, in
 * any form, script file included.
 *
 * Two readings, because either alone misses a case. The literal one reads each simple command's
 * words as written, so it holds even where the command can't be expanded. The expanded one judges
 * each word in command position by what static expansion says bash will run there, so
 * `P=powershell; "$P" x.ps1` is caught (Roger #37009). Expansion denies any reference it can't
 * resolve, so a command word the policy can't see is refused by that check, never passed here.
 */
import { expandShellTokens } from './shell-policy-expansion.ts';
import { commandPositions, wordsOf } from './shell-policy-shells.ts';
import { shellStructure } from './shell-policy-structure.ts';
import { scanShell } from './shell-policy-tokens.ts';

const SEPARATOR = /[;|&()\n`]/;
/** Programs that launch the program named after them (Git Bash's start is `cmd //c start`). */
const LAUNCHERS = new Set(['cygstart', 'start']);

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

function baseName(word: string): string {
	return (word.split(/[\\/]/).pop() ?? word).toLowerCase().replace(/\.exe$/, '');
}

/** Launcher switches whose next word is their value: start's /D, /NODE, /AFFINITY; cygstart's -a, -d. */
const VALUE_SWITCH = /^(?:\/d|\/node|\/affinity|-a|-d|--action|--directory)$/i;

/**
 * Command positions, plus every word a launcher could run (Morticia #37029, #37035; Roger
 * #37036). Git Bash's start hands its words to `cmd //c start`, which takes its first quoted
 * argument as the window title, and MSYS quotes only a word that is empty or holds a space. So
 * `start "a b" powershell` runs powershell, but `start "powershell" pwsh` reaches cmd unquoted
 * and runs powershell too. Quoting can't decide it, so both candidate words are judged: the first
 * two that aren't switches or a switch's value. Switches are judged as well, since a
 * `/c/Windows/…/powershell.exe` path looks like one. The program then gets its own positions, so
 * a wrapper or launcher in front of it (`start env powershell`) is seen through.
 */
function runPositions(words: string[], from = 0): number[] {
	const positions = commandPositions(words.slice(from)).map((position) => position + from);
	for (const position of [...positions]) {
		if (LAUNCHERS.has(baseName(words[position] as string))) {
			positions.push(...launchedPositions(words, position));
		}
	}
	return positions;
}

function launchedPositions(words: string[], launcher: number): number[] {
	const judged: number[] = [];
	let candidates = 0;
	for (let index = launcher + 1; index < words.length && candidates < 2; index += 1) {
		const word = words[index] as string;
		judged.push(index);
		if (VALUE_SWITCH.test(word)) {
			index += 1;
			if (index < words.length) judged.push(index);
		} else if (word !== '' && !/^[-/]/.test(word)) {
			candidates += 1;
			judged.push(...runPositions(words, index));
		}
	}
	return judged;
}

/** Separators split commands, so a quoted separator only makes this stricter, never looser. */
function literalCommandWords(command: string): boolean {
	return command.split(SEPARATOR).some((segment) => {
		const words = wordsOf(segment);
		return runPositions(words).some((index) => isWindowsPowerShell(words[index] as string));
	});
}

/**
 * The words bash will pass, one simple command at a time: each expanded value goes to the simple
 * command its source token sits in. Positions are judged on these values, not on the source text,
 * so a switch or title set through a variable (`S=/D; start $S dir powershell`) reads as bash
 * runs it.
 */
function expandedCommands(command: string): string[][] | undefined {
	const scan = scanShell(command);
	const expansion = expandShellTokens(scan.tokens, shellStructure(scan.tokens, scan.gap));
	if ('error' in expansion) return undefined;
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

function expandedCommandWords(command: string): boolean {
	return (expandedCommands(command) ?? []).some((words) =>
		runPositions(words).some((index) => isWindowsPowerShell(words[index] as string)),
	);
}

export function invokesWindowsPowerShell(command: string): boolean {
	return literalCommandWords(command) || expandedCommandWords(command);
}
