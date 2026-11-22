import {
	restoreProtectedDollars,
	tokenizeShell,
} from '../../../shared/src/agent/tools/shell-policy-tokens.ts';

/**
 * Command wrappers that run the rest of their words as a command: `sudo bash -c ...` runs bash, as
 * `env X=1 cat ...` runs cat. The classifier judges the wrapped command, so a wrapper can neither
 * hide a read nor turn a printed path into one (remediation-20261121-credential-disclosure-shell-
 * wrappers-and-option-arguments, Morticia L-3 on ad9cf732). xargs and su -c are not read: xargs
 * builds its command from stdin, and su's -c takes its user and shell from options it shares with
 * its login form; both stay a known limit in the record.
 */
interface Wrapper {
	/** Operands before the command it runs: timeout's duration, chroot's new root. */
	readonly operands?: number;
	/** Options after which it runs no command at all: `command -v`, `ionice -p`, `doas -C`. */
	readonly runsNothing?: RegExp;
	/** Its options that take the next word as their value. */
	readonly values: ReadonlySet<string>;
}

// A Map, not an object: a program named `constructor` or `__proto__` must not find an inherited
// property and take the wrapper path (Roger P2 on 1271145c).
const WRAPPERS = new Map<string, Wrapper>([
	['chroot', { operands: 1, values: new Set(['--groups', '--userspec']) }],
	['command', { runsNothing: /^-[A-Za-z]*[vV]/, values: new Set() }],
	['doas', { runsNothing: /^-[A-Za-z]*C/, values: new Set(['-u']) }],
	['env', { values: new Set(['--chdir', '--unset', '-C', '-u']) }],
	['exec', { values: new Set(['-a']) }],
	[
		'ionice',
		{
			runsNothing: /^-[A-Za-z]*[pPu]/,
			values: new Set(['--class', '--classdata', '-c', '-n']),
		},
	],
	['nice', { values: new Set(['--adjustment', '-n']) }],
	['nohup', { values: new Set() }],
	['stdbuf', { values: new Set(['--error', '--input', '--output', '-e', '-i', '-o']) }],
	[
		'sudo',
		{ values: new Set(['-C', '-D', '-g', '-h', '-p', '-r', '-R', '-t', '-T', '-u', '-U']) },
	],
	['time', { values: new Set(['--format', '--output', '-f', '-o']) }],
	['timeout', { operands: 1, values: new Set(['--kill-after', '--signal', '-k', '-s']) }],
]);

function programName(word: string): string {
	return (word.split(/[/\\]/).at(-1) ?? word).toLowerCase().replace(/\.exe$/, '');
}

/**
 * env's `-S` (`--split-string`) value is a command line env splits and runs itself, expanding
 * `${VAR}` whatever quotes the outer shell put round it (Morticia M-1 on 1271145c). Its words take
 * the place of the option; the words after it follow.
 * @param word The option word.
 * @param next The word after it.
 * @returns The split value and how many words the option used, or undefined when it is not -S.
 */
function splitString(
	word: string,
	next: string | undefined,
): { used: number; words: string[] } | undefined {
	const separate = word === '-S' || word === '--split-string';
	const value = separate
		? next
		: word.startsWith('--split-string=')
			? word.slice('--split-string='.length)
			: /^-S./.test(word)
				? word.slice(2)
				: undefined;
	if (value === undefined) return undefined;
	return {
		used: separate ? 2 : 1,
		words: tokenizeShell(restoreProtectedDollars(value)).map((token) => token.text),
	};
}

/**
 * The words of the command a segment actually runs, with any wrappers in front of it removed, a
 * chain such as `sudo env X=1 bash -c ...` included. A wrapper's own options are skipped with their
 * values, as are env's NAME=value assignments and the operands before the command. A wrapper that
 * runs nothing (`command -v bash`, or `env X=1` with no command) leaves no words.
 * @param words The segment's words, its program first.
 * @returns The wrapped command's words, its program first.
 */
export function withoutWrappers(words: readonly string[]): string[] {
	let rest = [...words];
	for (;;) {
		const name = programName(rest[0] ?? '');
		const wrapper = WRAPPERS.get(name);
		if (wrapper === undefined) return rest;
		let index = 1;
		let split: string[] | undefined;
		for (; index < rest.length; index++) {
			const word = rest[index]!;
			if (word === '--') {
				index++;
				break;
			}
			if (wrapper.runsNothing?.test(word)) return [];
			// env's NAME=value assignments, and its `-`, which empties the environment.
			if (name === 'env' && (word === '-' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word))) continue;
			const splitValue = name === 'env' ? splitString(word, rest[index + 1]) : undefined;
			if (splitValue !== undefined) {
				split = splitValue.words;
				index += splitValue.used;
				break;
			}
			if (!word.startsWith('-') || word === '-') break;
			if (wrapper.values.has(word)) index++;
		}
		rest =
			split === undefined
				? rest.slice(index + (wrapper.operands ?? 0))
				: [...split, ...rest.slice(index)];
	}
}
