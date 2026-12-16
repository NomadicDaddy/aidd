/**
 * The words a command puts before `git`, for the wide-root git check (shell-policy-git-elsewhere.ts):
 * whether they may run it somewhere other than the working directory (#100847).
 */

/** Whether a path stays inside the run's own working directory. */
export type Inside = (target: string) => boolean;

/** Words that run the command after them where they are, and so may come before `git`. */
const PASSES_THROUGH = new Set([
	'!',
	'(',
	'{',
	'command',
	'do',
	'else',
	'exec',
	'if',
	'nice',
	'nohup',
	'then',
	'time',
	'until',
	'while',
]);

/**
 * Whether the words before a `git` may run it somewhere else (#100847). Anything but an assignment,
 * a word that passes straight through, or an `env` whose options stay inside counts as moving:
 * `env -C ..`, `find .. -execdir`, `xargs` with options, `sudo`.
 */
export function prefixLeaves(prefix: string[], inside: Inside): boolean {
	for (let at = 0; at < prefix.length; at += 1) {
		const word = prefix[at] as string;
		if (/^[A-Za-z_]\w*=/.test(word) || PASSES_THROUGH.has(word)) continue;
		if (word !== 'env' || envLeaves(prefix, at, inside)) return true;
		at = envCommandAt(prefix, at) - 1;
	}
	return false;
}

/** Whether the `env` at `at` changes directory to somewhere outside, or has an option not read. */
export function envLeaves(words: string[], at: number, inside: Inside): boolean {
	const end = envCommandAt(words, at);
	for (let index = at + 1; index < end; index += 1) {
		const option = readEnvOption(words[index] as string, words[index + 1]);
		if (option === 'unreadable') return true;
		if (option.dir !== undefined && !inside(option.dir)) return true;
		if (option.next) index += 1;
	}
	return false;
}

/** The index of the first word after the `env` at `at` that is not one of its options. */
function envCommandAt(words: string[], at: number): number {
	let index = at + 1;
	while (index < words.length && (words[index] as string).startsWith('-')) {
		const option = readEnvOption(words[index] as string, words[index + 1]);
		index += option !== 'unreadable' && option.next ? 2 : 1;
	}
	return index;
}

/** One `env` option: a directory change (`-C`, `--chdir`), or one that leaves the directory alone. */
function readEnvOption(
	word: string,
	nextWord: string | undefined,
): 'unreadable' | { dir?: string; next: boolean } {
	if (['--ignore-environment', '--null', '-0', '-i'].includes(word)) return { next: false };
	if (['--unset', '-u'].includes(word)) return { next: true };
	if (/^(?:-u.|--unset=)/.test(word)) return { next: false };
	if (['--chdir', '-C'].includes(word)) return { dir: nextWord ?? '', next: true };
	const attached = /^(?:-C|--chdir=)(.+)$/.exec(word);
	return attached === null ? 'unreadable' : { dir: attached[1] as string, next: false };
}
