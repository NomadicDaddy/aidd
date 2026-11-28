/**
 * Commands that print the environment.
 *
 * The tool subprocess runs with a stripped environment, so a dump cannot reach a provider key.
 * It does reach the home directory variables, which the policy otherwise refuses to let a command
 * name. The check used to be one regex on `printenv`, and a redirect, a flag, a second variable
 * name, or any of the other commands that print the environment went through.
 *
 * It is a lexical scan: it finds the shell's own dump commands at every position bash would run a
 * word as a command (commandPositions: through `command`, `builtin`, `time`, `{`, `do` and the
 * other wrappers it lists), with names decoded as bash decodes them (wordsOf: `print\env` and
 * `e''nv` run `printenv` and `env`). `eval`, `bash -c` and the like never reach it: the policy's
 * construct check (runsTextAsCommands) refuses them first. It does not stop a launched program
 * from reading its own
 * environment, such as `node -e 'console.log(process.env)'`; buildToolSubprocessEnv's stripped
 * environment is the credential boundary. `command -v env`, which only prints env's path, is
 * refused too: the check reads it as a bare `env` and does not special-case the lookup.
 */

import { simpleCommands } from './shell-policy-git.ts';
import { commandPositions, isAssignment, wordsOf } from './shell-policy-shells.ts';

/**
 * Redirections are not arguments: `printenv > out.txt` is still a bare `printenv`. Stripped before
 * wordsOf, which leaves a dangling `2>` (from `printenv 2>&1`, split at its `&`) as a word.
 */
const REDIRECTION = /\d*(?:>>?|<)&?\s*[^\s;|&()]*/g;

/** `declare`, `typeset` and `export` print every variable when given only these flags. */
const LISTING_FLAGS = /^-[prx]+$/;

function commandName(word: string): string {
	return (word.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.exe$/, '');
}

/** True when the command at `words[0]`, given the words after it, prints the environment. */
function dumpsAt(words: string[], homeNames: ReadonlySet<string>): boolean {
	const args = words.slice(1);
	const operands = args.filter((arg) => !arg.startsWith('-'));
	switch (commandName(words[0] ?? '')) {
		case 'declare':
		case 'export':
		case 'typeset':
			return args.every((arg) => LISTING_FLAGS.test(arg));
		case 'env': {
			// `env` runs a command when one is named; with only options and assignments it prints.
			const rest = args.filter((arg) => !isAssignment(arg));
			const unset = rest.filter((_, at) => !['--unset', '-u'].includes(rest[at - 1] ?? ''));
			return unset.every((arg) => arg.startsWith('-'));
		}
		case 'printenv':
			return (
				operands.length === 0 || operands.some((arg) => homeNames.has(arg.toUpperCase()))
			);
		case 'set':
			return args.length === 0;
		default:
			return false;
	}
}

/** Every word bash would run as a command in the segment, judged with the words after it. */
function segmentDumps(segment: string, homeNames: ReadonlySet<string>): boolean {
	const words = wordsOf(segment.replace(REDIRECTION, ' '));
	return commandPositions(words).some((index) => dumpsAt(words.slice(index), homeNames));
}

export function dumpsEnvironment(command: string, homeVariableNames: string[]): boolean {
	const homeNames = new Set(homeVariableNames.map((name) => name.toUpperCase()));
	for (const honourQuotes of [true, false]) {
		for (const segment of simpleCommands(command, honourQuotes)) {
			if (segmentDumps(segment, homeNames)) return true;
		}
	}
	return false;
}
