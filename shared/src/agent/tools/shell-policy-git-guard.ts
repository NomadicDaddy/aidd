/**
 * Ways around the repository's pre-push guard, and git aliases.
 *
 * The force-push guard is a pre-push hook. `--no-verify` skips it, and so does any `core.hooksPath`
 * that doesn't lead to it; `remote.<name>.push` and `remote.<name>.mirror` make a plain-looking
 * `git push` force or mirror. And `git -c alias.x='push --force --no-verify origin main' x` ran a
 * push no word of the command spelled. Measured in a disposable repository, each of these moved a
 * remote branch with a forced update while the policy returned null (audit GIT-DESTRUCTIVE-SAFETY).
 *
 * The guard settings are refused in a command that also pushes, and `git config` may not write
 * them at all, since a later push would then skip the guard with nothing in its own text to see.
 * An alias the command defines with `-c` is judged as the command it expands to; one this check
 * can't read (`--config-env`, or set through the environment) is refused. An alias defined in a
 * config file is still the residual the audit records.
 */

/** `core.hooksPath`, `remote.<name>.push` and `remote.<name>.mirror`, but not `pushurl`. */
const GUARD_SETTING = /core\.hookspath|remote\.\S*\.(?:push|mirror)(?![A-Za-z0-9])/i;
/** An alias defined through the environment, whose name or value this check can't pair up. */
const ENVIRONMENT_ALIAS = /GIT_CONFIG_(?:KEY_\d+|PARAMETERS)=\S*alias\./i;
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

/**
 * True when the command names a guard setting and also pushes, or defines an alias through the
 * environment.
 * @param reading One reading of the whole command.
 */
export function bypassesPushGuard(reading: string): boolean {
	if (ENVIRONMENT_ALIAS.test(reading)) return true;
	return GUARD_SETTING.test(reading) && /(?:^|[^A-Za-z0-9-])push(?![A-Za-z0-9-])/.test(reading);
}

/**
 * True when `git config` would write a guard setting. Reading one is allowed.
 * @param args The words after `git`.
 */
export function configWritesGuardSetting(args: string[]): boolean {
	const at = args.indexOf('config');
	if (at === -1) return false;
	const rest = args.slice(at + 1);
	if (rest.some((word) => CONFIG_READS.has(word))) return false;
	return rest.some((word) => GUARD_SETTING.test(word));
}

/**
 * The command lines the aliases this invocation defines would run. `!` makes an alias a shell
 * command, run with the remaining words appended; otherwise git runs the alias text as its own
 * arguments. Null means an alias is defined in a way this check can't read.
 * @param args The words after `git`.
 */
export function aliasExpansions(args: string[]): null | string[] {
	const aliases = new Map<string, string>();
	let index = 0;
	for (; index < args.length; index += 1) {
		const word = args[index] ?? '';
		if (/^--config-env(?:=|$)/.test(word) && /alias\./i.test(word + (args[index + 1] ?? ''))) {
			return null;
		}
		if (word === '-c') {
			const value = args[index + 1] ?? '';
			const alias = /^alias\.([^=]+)=([\s\S]*)$/i.exec(value);
			if (alias !== null) aliases.set((alias[1] ?? '').toLowerCase(), alias[2] ?? '');
			index += 1;
			continue;
		}
		if (!word.startsWith('-')) break;
	}
	const expansion = aliases.get((args[index] ?? '').toLowerCase());
	if (expansion === undefined) return [];
	const rest = args.slice(index + 1).join(' ');
	return [
		expansion.startsWith('!') ? `${expansion.slice(1)} ${rest}` : `git ${expansion} ${rest}`,
	];
}
