/**
 * One reading of a command's arguments, for the .git-directory check (shell-policy-git-dir.ts).
 *
 * Every word gets exactly one role: an option letter, an option's value, a `-t` folder or an
 * operand. A short-option cluster is read left to right, and the first letter that takes a value
 * takes the rest of the word (`-vtattic` names `attic`) or else the next word (`-t attic`), so a
 * value is never read again as option letters. `--` ends the options. A long option is read by its
 * full name or any prefix GNU accepts (`--target`, `--dir`), with its value after `=` or in the
 * next word.
 */

/** Short options that take a value, per command; `t` names the target folder. */
const VALUE_LETTERS: Readonly<Record<string, string>> = {
	cp: 'St',
	install: 'gmoSt',
	ln: 'St',
	mv: 'St',
};

/** The roles of a command's arguments. */
export interface ParsedArgs {
	/** Short option letters without a value, and `d` for `--directory`. */
	flags: Set<string>;
	operands: string[];
	/** Every folder `-t` or `--target-directory` names. */
	targets: string[];
}

/**
 * Reads the arguments of one command into their roles.
 * @param tool The command's program name, which decides the letters that take a value.
 * @param args The words after the command name.
 * @returns The flags, operands and target folders.
 */
export function parseArgs(tool: string, args: readonly string[]): ParsedArgs {
	const parsed: ParsedArgs = { flags: new Set(), operands: [], targets: [] };
	const valued = VALUE_LETTERS[tool] ?? '';
	let at = 0;
	while (at < args.length) at = readArg(args, at, valued, parsed);
	parsed.operands = parsed.operands.filter((operand) => operand !== '');
	return parsed;
}

/** Reads the word at `at` and returns where the next unread word starts. */
function readArg(args: readonly string[], at: number, valued: string, parsed: ParsedArgs): number {
	const arg = args[at] ?? '';
	const next = args[at + 1];
	if (arg === '--') {
		parsed.operands.push(...args.slice(at + 1));
		return args.length;
	}
	if (arg.startsWith('--')) return at + readLong(arg, next, valued, parsed);
	if (/^-./.test(arg)) return at + readCluster(arg, next, valued, parsed);
	parsed.operands.push(arg);
	return at + 1;
}

/** Reads a long option, and returns how many words it used: 2 when its value is the next word. */
function readLong(
	arg: string,
	next: string | undefined,
	valued: string,
	parsed: ParsedArgs,
): number {
	const target = valued.includes('t') ? longOption(arg, 'target-directory', 1) : null;
	if (target !== null) {
		parsed.targets.push(target.value ?? next ?? '');
		return target.value === undefined ? 2 : 1;
	}
	if (longOption(arg, 'directory', 2) !== null) parsed.flags.add('d');
	return 1;
}

/**
 * Reads a short-option cluster such as `-vt`, and returns how many words it used. The first letter
 * that takes a value ends the cluster: the rest of the word is its value, or else the next word is.
 */
function readCluster(
	arg: string,
	next: string | undefined,
	valued: string,
	parsed: ParsedArgs,
): number {
	for (let at = 1; at < arg.length; at += 1) {
		const letter = arg[at] ?? '';
		if (!valued.includes(letter)) {
			parsed.flags.add(letter);
			continue;
		}
		return readValue(letter, arg.slice(at + 1), next, parsed);
	}
	return 1;
}

/**
 * Takes a value-taking letter's value: the rest of its word, or else the next word. Returns how many
 * words the cluster used. Only `t`'s value is kept, as a target folder.
 */
function readValue(
	letter: string,
	attached: string,
	next: string | undefined,
	parsed: ParsedArgs,
): number {
	const value = attached === '' ? (next ?? '') : attached;
	if (letter === 't') parsed.targets.push(value);
	return attached === '' ? 2 : 1;
}

/** A long option written as `full` or a prefix of it at least `shortest` letters long, and its `=` value. */
function longOption(arg: string, full: string, shortest: number): { value?: string } | null {
	const equals = arg.indexOf('=');
	const name = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
	if (name.length < shortest || !full.startsWith(name)) return null;
	return equals === -1 ? {} : { value: arg.slice(equals + 1) };
}
