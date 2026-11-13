/**
 * Ways around the repository's pre-push guard, and git aliases.
 *
 * The force-push guard is a pre-push hook. `--no-verify` skips it, and so does any `core.hooksPath`
 * that doesn't lead to it; `remote.<name>.push` and `remote.<name>.mirror` make a plain-looking
 * `git push` force or mirror, and an included config file or a substitute global or system config
 * can set any of them. And `git -c alias.x='push --force --no-verify origin main' x` ran a push no
 * word of the command spelled. Measured in a disposable repository, each of these moved a remote
 * branch with a forced update while the policy returned null (audit GIT-DESTRUCTIVE-SAFETY).
 *
 * The guard settings are refused in a command that also pushes, and `git config` and
 * `git remote add --mirror` may not write them at all, since a later push would then skip the guard
 * with nothing in its own text to see. An alias the command defines with `-c` is judged as the
 * command it expands to, through any chain of aliases; one this check can't read (`--config-env`,
 * set through the environment, or a chain that doesn't end) is refused. An alias already in a
 * config file, and a config file written directly, remain the residual the audit records.
 */

/**
 * `core.hooksPath`, `remote.<name>.push` and `remote.<name>.mirror` (not `pushurl`), and the
 * include settings that can bring any of them in from another file.
 */
const GUARD_SETTING =
	/core\.hookspath|remote\.\S*\.(?:push|mirror)(?![A-Za-z0-9])|include\.path|includeif\./i;
/** A substitute config file for the whole command, which can hold any setting. */
const SUBSTITUTE_CONFIG = /(?:^|[\s;&|(])GIT_CONFIG(?:_GLOBAL|_SYSTEM)?=/;
/** An alias defined through the environment, whose name or value this check can't pair up. */
const ENVIRONMENT_ALIAS = /GIT_CONFIG_(?:KEY_\d+|PARAMETERS)=\S*alias\./i;
/** `push` as a word of its own, not the value of an option such as `--grep=push`. */
const PUSH_WORD = /(?:^|[\s;&|(])push(?![A-Za-z0-9-])/;
/** `git config` modes that only read. */
const CONFIG_READS = new Set([
	'--get',
	'--get-all',
	'--get-regexp',
	'--get-urlmatch',
	'--list',
	'-l',
	'get',
	'list',
]);
/** An alias that names another alias is followed this far; a longer chain is refused. */
const MAX_ALIAS_DEPTH = 8;

/**
 * True when the command names a guard setting or a substitute config and also pushes, or defines
 * an alias through the environment.
 * @param reading One reading of the whole command.
 */
export function bypassesPushGuard(reading: string): boolean {
	if (ENVIRONMENT_ALIAS.test(reading)) return true;
	return (
		(GUARD_SETTING.test(reading) || SUBSTITUTE_CONFIG.test(reading)) && PUSH_WORD.test(reading)
	);
}

/**
 * True when `git config` would write a guard setting, or `git remote` would set up a mirror.
 * Reading a setting is allowed.
 * @param args The words after `git`.
 */
export function configWritesGuardSetting(args: string[]): boolean {
	const remote = args.indexOf('remote');
	if (remote !== -1 && args.slice(remote + 1).some((word) => word.startsWith('--mirror'))) {
		return true;
	}
	const at = args.indexOf('config');
	if (at === -1) return false;
	const rest = args.slice(at + 1);
	if (rest.some((word) => CONFIG_READS.has(word))) return false;
	return rest.some((word) => GUARD_SETTING.test(word));
}

/** Every `-c alias.NAME=VALUE` among the words, by lower-cased name; null for an unreadable one. */
function definedAliases(args: string[]): Map<string, string> | null {
	const aliases = new Map<string, string>();
	for (const [index, word] of args.entries()) {
		if (/^--config-env(?:=|$)/.test(word) && /alias\./i.test(word + (args[index + 1] ?? ''))) {
			return null;
		}
		if (word !== '-c') continue;
		const alias = /^alias\.([^=]+)=([\s\S]*)$/i.exec(args[index + 1] ?? '');
		if (alias !== null) aliases.set((alias[1] ?? '').toLowerCase(), alias[2] ?? '');
	}
	return aliases;
}

/**
 * The first word of an alias value as git reads it, and the raw text after it. Git splits an alias
 * with shell quoting before it looks the first word up, so `"b"`, `'b'`, `b""` and `\b` all name
 * alias `b`; splitting on spaces alone left the quotes on and missed the chain (Roger, a9d00ced).
 */
function aliasHead(value: string): { head: string; rest: string } {
	let head = '';
	let quote: '"' | "'" | null = null;
	let index = value.length - value.trimStart().length;
	for (; index < value.length; index += 1) {
		const ch = value[index] ?? '';
		if (quote === "'") {
			if (ch === "'") quote = null;
			else head += ch;
		} else if (ch === '\\') {
			index += 1;
			head += value[index] ?? '';
		} else if (quote === '"') {
			if (ch === '"') quote = null;
			else head += ch;
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (/\s/.test(ch)) {
			break;
		} else {
			head += ch;
		}
	}
	return { head, rest: value.slice(index) };
}

/** The text an alias finally runs, following aliases of aliases; null past the depth limit. */
function resolveAlias(aliases: Map<string, string>, name: string, rest: string): null | string {
	let value = aliases.get(name) ?? '';
	let tail = rest;
	for (let depth = 0; depth < MAX_ALIAS_DEPTH; depth += 1) {
		if (value.startsWith('!')) return `${value.slice(1)} ${tail}`;
		const { head, rest: more } = aliasHead(value);
		const next = aliases.get(head.toLowerCase());
		if (next === undefined) return `git ${value} ${tail}`;
		tail = `${more} ${tail}`;
		value = next;
	}
	return null;
}

/**
 * The command lines the aliases this invocation defines would run. `!` makes an alias a shell
 * command, run with the remaining words appended; otherwise git runs the alias text as its own
 * arguments. Global options before the subcommand can take values (`-C .`, `--git-dir x`), so
 * every word that names a defined alias is judged as the subcommand, not only the first bare one.
 * Null means an alias is defined in a way this check can't read, or its chain doesn't end.
 * @param args The words after `git`.
 */
export function aliasExpansions(args: string[]): null | string[] {
	const aliases = definedAliases(args);
	if (aliases === null) return null;
	if (aliases.size === 0) return [];
	const expansions: string[] = [];
	for (const [index, word] of args.entries()) {
		if (!aliases.has(word.toLowerCase()) || args[index - 1] === '-c') continue;
		const text = resolveAlias(aliases, word.toLowerCase(), args.slice(index + 1).join(' '));
		if (text === null) return null;
		expansions.push(text);
	}
	return expansions;
}
