/**
 * Command wrappers that run the rest of their words as a command: `sudo bash -c ...` runs bash, as
 * `env X=1 cat ...` runs cat. The classifier judges the wrapped command, so a wrapper can neither
 * hide a read nor turn a printed path into one (remediation-20261121-credential-disclosure-shell-
 * wrappers-and-option-arguments, Morticia L-3 on ad9cf732).
 */

/** For each wrapper, its options that take the next word as their value. */
const WRAPPERS: Record<string, ReadonlySet<string>> = {
	command: new Set(),
	env: new Set(['--chdir', '--split-string', '--unset', '-C', '-S', '-u']),
	exec: new Set(['-a']),
	nice: new Set(['--adjustment', '-n']),
	nohup: new Set(),
	sudo: new Set(['-C', '-D', '-g', '-h', '-p', '-r', '-R', '-t', '-T', '-u', '-U']),
	timeout: new Set(['--kill-after', '--signal', '-k', '-s']),
};

/** `command -v` and `command -V` print where a command is; they run nothing. */
const DESCRIBES = /^-[A-Za-z]*[vV]/;

function programName(word: string): string {
	return (word.split(/[/\\]/).at(-1) ?? word).toLowerCase().replace(/\.exe$/, '');
}

/**
 * The words of the command a segment actually runs, with any wrappers in front of it removed, a
 * chain such as `sudo env X=1 bash -c ...` included. A wrapper's own options are skipped with their
 * values, as are env's NAME=value assignments and timeout's duration. A wrapper that runs nothing
 * (`command -v bash`, or `env X=1` with no command) leaves no words.
 * @param words The segment's words, its program first.
 * @returns The wrapped command's words, its program first.
 */
export function withoutWrappers(words: readonly string[]): string[] {
	let rest = [...words];
	for (;;) {
		const wrapper = programName(rest[0] ?? '');
		const takesValue = WRAPPERS[wrapper];
		if (takesValue === undefined) return rest;
		let index = 1;
		for (; index < rest.length; index++) {
			const word = rest[index]!;
			if (word === '--') {
				index++;
				break;
			}
			if (wrapper === 'command' && DESCRIBES.test(word)) return [];
			// env's NAME=value assignments, and its `-`, which empties the environment.
			if (wrapper === 'env' && (word === '-' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)))
				continue;
			if (!word.startsWith('-') || word === '-') break;
			if (takesValue.has(word)) index++;
		}
		// timeout's first operand is its duration, not the command it runs.
		if (wrapper === 'timeout') index++;
		rest = rest.slice(index);
	}
}
