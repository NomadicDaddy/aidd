/**
 * One reading of a command's arguments, for the .git-directory check (shell-policy-git-dir.ts).
 *
 * Every word gets exactly one role: an option letter, an option's value, a `-t` folder or an
 * operand. A short-option cluster is read left to right, and the first letter that takes a value
 * takes the rest of the word (`-vtattic` names `attic`) or else the next word (`-t attic`), so a
 * value is never read again as option letters. `--` ends the options. A long option is read by its
 * full name or by a prefix that names only one of the command's options (`--target`, `--su`), as
 * GNU getopt reads it. One that requires a value takes it after `=` or else from the next word,
 * like its short form; any other takes nothing from the next word. Only cp, install, ln and mv
 * have value-taking options; the other commands judged read every non-option word as an operand.
 */

/** Short options that take a value, per command; `t` names the target folder. */
const VALUE_LETTERS: Readonly<Record<string, string>> = {
	cp: 'St',
	install: 'gmoSt',
	ln: 'St',
	mv: 'St',
};

/**
 * Long options per command, from GNU coreutils 9.0's `--help` plus the options later 9.x releases
 * added. `name=` takes a value (after `=` or in the next word), `name?` takes one only after `=`,
 * and a bare name takes none.
 */
const LONG_OPTIONS: Readonly<Record<string, ReadonlyMap<string, LongValue>>> = {
	cp: longTable(
		'archive attributes-only backup? context? copy-contents debug dereference force help ' +
			'interactive keep-directory-symlink link no-clobber no-dereference no-preserve= ' +
			'no-target-directory one-file-system parents preserve? recursive reflink? ' +
			'remove-destination sparse= strip-trailing-slashes suffix= symbolic-link ' +
			'target-directory= update? verbose version',
	),
	install: longTable(
		'backup? compare context? debug directory group= help mode= no-target-directory owner= ' +
			'preserve-context preserve-timestamps strip strip-program= suffix= target-directory= ' +
			'verbose version',
	),
	ln: longTable(
		'backup? directory force help interactive logical no-dereference no-target-directory ' +
			'physical relative suffix= symbolic target-directory= verbose version',
	),
	mv: longTable(
		'backup? context debug exchange force help interactive no-clobber no-copy ' +
			'no-target-directory strip-trailing-slashes suffix= target-directory= update? verbose ' +
			'version',
	),
};

type LongValue = 'none' | 'optional' | 'required';

/** How a command reads its options: its value-taking short letters, and all its long options. */
interface Syntax {
	letters: string;
	longs: ReadonlyMap<string, LongValue>;
}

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
	const syntax: Syntax = {
		letters: VALUE_LETTERS[tool] ?? '',
		longs: LONG_OPTIONS[tool] ?? new Map(),
	};
	let at = 0;
	while (at < args.length) at = readArg(args, at, syntax, parsed);
	parsed.operands = parsed.operands.filter((operand) => operand !== '');
	return parsed;
}

/** Reads the word at `at` and returns where the next unread word starts. */
function readArg(args: readonly string[], at: number, syntax: Syntax, parsed: ParsedArgs): number {
	const arg = args[at] ?? '';
	const next = args[at + 1];
	if (arg === '--') {
		parsed.operands.push(...args.slice(at + 1));
		return args.length;
	}
	if (arg.startsWith('--')) return at + readLong(arg, next, syntax.longs, parsed);
	if (/^-./.test(arg)) return at + readCluster(arg, next, syntax.letters, parsed);
	parsed.operands.push(arg);
	return at + 1;
}

/**
 * Reads a long option, and returns how many words it used: 2 when it takes a value and the value is
 * the next word. The option is named in full or by a prefix that names only one of the command's
 * options; an ambiguous or unknown name makes the command fail, so it is read as taking nothing.
 */
function readLong(
	arg: string,
	next: string | undefined,
	longs: ReadonlyMap<string, LongValue>,
	parsed: ParsedArgs,
): number {
	const { name, value } = splitLong(arg);
	const option = resolveLong(longs, name);
	if (option === undefined) return 1;
	const separate = value === undefined && longs.get(option) === 'required';
	recordLong(option, separate ? next : value, parsed);
	return separate ? 2 : 1;
}

/** A long option's name and, when it is written with `=`, its value. */
function splitLong(arg: string): { name: string; value?: string } {
	const equals = arg.indexOf('=');
	if (equals === -1) return { name: arg.slice(2) };
	return { name: arg.slice(2, equals), value: arg.slice(equals + 1) };
}

/** Records what a long option says about the operands: a target folder, or directory mode. */
function recordLong(option: string, value: string | undefined, parsed: ParsedArgs): void {
	if (option === 'target-directory') parsed.targets.push(value ?? '');
	if (option === 'directory') parsed.flags.add('d');
}

/** The long option a name or unique prefix stands for, as GNU getopt resolves it. */
function resolveLong(longs: ReadonlyMap<string, LongValue>, name: string): string | undefined {
	if (name === '') return undefined;
	if (longs.has(name)) return name;
	const matches = [...longs.keys()].filter((option) => option.startsWith(name));
	return matches.length === 1 ? matches[0] : undefined;
}

/** Reads a space-separated option list into a map of how each option takes its value. */
function longTable(list: string): ReadonlyMap<string, LongValue> {
	return new Map(
		list.split(' ').map((entry): [string, LongValue] => {
			if (entry.endsWith('=')) return [entry.slice(0, -1), 'required'];
			if (entry.endsWith('?')) return [entry.slice(0, -1), 'optional'];
			return [entry, 'none'];
		}),
	);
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
