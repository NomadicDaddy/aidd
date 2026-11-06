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

/**
 * Command positions, plus the program each launcher runs: the first word after `start` or
 * `cygstart` that isn't its empty title or a `/` or `-` switch (Morticia #37029).
 */
function runPositions(words: string[]): number[] {
	const positions = commandPositions(words);
	for (const position of [...positions]) {
		if (!LAUNCHERS.has(baseName(words[position] as string))) continue;
		const target = words.findIndex(
			(word, index) => index > position && word !== '' && !/^[-/]/.test(word),
		);
		if (target !== -1) positions.push(target);
	}
	return positions;
}

/** Separators split commands, so a quoted separator only makes this stricter, never looser. */
function literalCommandWords(command: string): boolean {
	return command.split(SEPARATOR).some((segment) => {
		const words = wordsOf(segment);
		return runPositions(words).some((index) => isWindowsPowerShell(words[index] as string));
	});
}

/** The token indices bash runs as a command word, one simple command at a time. */
function commandTokenIndices(texts: string[], gaps: string[]): Set<number> {
	const indices = new Set<number>();
	let start = 0;
	for (let index = 0; index <= texts.length; index += 1) {
		if (index < texts.length && (index === start || !SEPARATOR.test(gaps[index] ?? '')))
			continue;
		const segment = texts.slice(start, index).map((text) => text.replace(/^(["'])\1$/, ''));
		for (const position of runPositions(segment)) indices.add(start + position);
		start = index;
	}
	return indices;
}

function expandedCommandWords(command: string): boolean {
	const scan = scanShell(command);
	const structure = shellStructure(scan.tokens, scan.gap);
	const expansion = expandShellTokens(scan.tokens, structure);
	if ('error' in expansion) return false;
	const commandTokens = commandTokenIndices(
		scan.tokens.map((token) => token.text),
		scan.tokens.map((token) => token.gap),
	);
	return expansion.tokens.some(
		(value, index) =>
			commandTokens.has(expansion.origins[index] ?? -1) && isWindowsPowerShell(value),
	);
}

export function invokesWindowsPowerShell(command: string): boolean {
	return literalCommandWords(command) || expandedCommandWords(command);
}
