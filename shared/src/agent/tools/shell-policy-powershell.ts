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

function isWindowsPowerShell(word: string): boolean {
	const name = (word.split(/[\\/]/).pop() ?? word).toLowerCase();
	return name === 'powershell' || name === 'powershell.exe';
}

/** Separators split commands, so a quoted separator only makes this stricter, never looser. */
function literalCommandWords(command: string): boolean {
	return command.split(SEPARATOR).some((segment) => {
		const words = wordsOf(segment);
		return commandPositions(words).some((index) => isWindowsPowerShell(words[index] as string));
	});
}

/** The token indices bash runs as a command word, one simple command at a time. */
function commandTokenIndices(texts: string[], gaps: string[]): Set<number> {
	const indices = new Set<number>();
	let start = 0;
	for (let index = 0; index <= texts.length; index += 1) {
		if (index < texts.length && (index === start || !SEPARATOR.test(gaps[index] ?? '')))
			continue;
		const segment = texts.slice(start, index);
		for (const position of commandPositions(segment)) indices.add(start + position);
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
