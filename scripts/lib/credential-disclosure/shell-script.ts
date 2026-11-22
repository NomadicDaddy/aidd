import {
	EMPTY_WORD,
	restoreProtectedDollars,
	tokenizeShell,
} from '../../../shared/src/agent/tools/shell-policy-tokens.ts';
import { withoutWrappers } from './wrappers.ts';

/** Shells that run their `-c` command string as bash does, with or without Windows' `.exe`. */
const POSIX_SHELLS = new Set(
	['bash', 'dash', 'sh', 'zsh'].flatMap((name) => [name, `${name}.exe`]),
);

/** Shells whose script is every word after their script flag, read by their own rules. */
const OTHER_SHELLS = new Set([
	'cmd',
	'cmd.exe',
	'powershell',
	'powershell.exe',
	'pwsh',
	'pwsh.exe',
]);

/** bash's long options that take the next word as their argument; `-o` and `-O` are clusters. */
const OPTION_ARGUMENTS = new Set(['--init-file', '--rcfile']);

/**
 * The words of the command `segment` runs, as bash reads them, a word that quotes left empty (`''`)
 * included, with any wrapper in front of it (sudo, env and the like) removed.
 */
function commandWords(segment: string): string[] {
	const words: string[] = [];
	for (const token of tokenizeShell(segment)) {
		for (const char of token.gap) if (char === EMPTY_WORD) words.push('');
		words.push(token.text);
	}
	return withoutWrappers(words);
}

/**
 * bash runs only the command-string operand of `-c`: the first word after its options, an empty
 * one included. Later words are positional data, `$0` first, and run nothing (Roger #61966). The
 * flag may sit in a cluster such as `-lc` (Morticia L-2, #61967).
 */
function posixCommandString(words: string[]): string | undefined {
	let readsCommand = false;
	for (let index = 0; index < words.length; index++) {
		const word = words[index]!;
		if (word === '--' || word === '-')
			return readsCommand ? (words[index + 1] ?? '') : undefined;
		if (OPTION_ARGUMENTS.has(word)) index++;
		else if (/^[-+][A-Za-z]+$/.test(word)) {
			readsCommand ||= /^-[A-Za-z]*c/.test(word);
			// Each `o` or `O` in a cluster takes the next word as its argument, so in
			// `-ceo pipefail` the command string is the word after `pipefail` (Morticia #61998).
			index += (word.slice(1).match(/[oO]/g) ?? []).length;
		} else if (!word.startsWith('--')) return readsCommand ? word : undefined;
	}
	return readsCommand ? '' : undefined;
}

/**
 * The script a shell in `segment` is asked to run, as that shell reads it, or undefined when the
 * segment runs no shell script. For a POSIX shell that is its `-c` command string, with each `$`
 * the outer shell's single quotes protected given back: to the shell that runs the script it is a
 * real `$`, so its `$'...'` and `$(...)` are read there (Morticia L-1, #61950). PowerShell and cmd
 * read neither, and a backtick is PowerShell's escape, so their script is the words after
 * `-Command` or `/c` as they stand. A wrapper in front of the shell is looked through.
 * @param segment One simple command.
 * @returns The script, which may be empty, or undefined.
 */
export function shellScript(segment: string): string | undefined {
	const [programWord, ...words] = commandWords(segment);
	const program = (programWord ?? '').split(/[/\\]/).at(-1)?.toLowerCase() ?? '';
	if (POSIX_SHELLS.has(program)) {
		const script = posixCommandString(words);
		return script === undefined ? undefined : restoreProtectedDollars(script);
	}
	if (!OTHER_SHELLS.has(program)) return undefined;
	const scriptIndex = words.findIndex((word) =>
		['-c', '-command', '/c'].includes(word.toLowerCase()),
	);
	return scriptIndex < 0 ? undefined : words.slice(scriptIndex + 1).join(' ');
}
