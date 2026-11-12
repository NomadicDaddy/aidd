/**
 * Glob arguments in the bash workspace policy.
 *
 * Containment judges an argument as a path, but bash expands `lin*`, `l?nk` or `[l]ink` before
 * the program sees it, and the literal spelling never exists on disk, so the symlink walk stopped
 * at the workspace root and let `cat` read a file through a link that leaves it. A token
 * with glob characters is therefore expanded the way bash would, inside the real workspace root,
 * and every match is judged like a literal path.
 */

const GLOB_CHARACTERS = /[*?[]/;

/**
 * The most matches one glob argument may expand to. Past it the command is refused: judging an
 * unbounded expansion would make the policy as slow as the largest tree an agent can name.
 */
export const MAX_GLOB_MATCHES = 1000;

export function hasGlobCharacters(candidate: string): boolean {
	return GLOB_CHARACTERS.test(candidate);
}

/**
 * Judge every match of a glob argument with `check`, the same symlink containment a literal path
 * gets. Links are followed while scanning, so a pattern that reaches through a link names the
 * linked path and the check sees where it really goes.
 * @param pattern The glob argument, relative to `folder`.
 * @param folder The folder bash expands it in: the workspace root, or a folder the command cd's to.
 * @param check The per-path containment check; returns an error or null.
 * @returns The first violation, a refusal past MAX_GLOB_MATCHES, or null.
 */
export function checkGlobMatches(
	pattern: string,
	folder: string,
	check: (match: string) => null | string,
): null | string {
	let count = 0;
	let scan: IterableIterator<string>;
	try {
		scan = new Bun.Glob(pattern).scanSync({
			cwd: folder,
			dot: true,
			followSymlinks: true,
			onlyFiles: false,
			throwErrorOnBrokenSymlink: false,
		});
	} catch {
		// Not a pattern Bun can read; bash would pass it on literally, which the literal check judged.
		return null;
	}
	for (const match of scan) {
		count += 1;
		if (count > MAX_GLOB_MATCHES) {
			return `ERROR: bash command glob ${pattern} matches more than ${String(MAX_GLOB_MATCHES)} paths, too many to check against the workspace; name the files or narrow the pattern`;
		}
		const violation = check(match);
		if (violation !== null) return `${violation} (via glob ${pattern})`;
	}
	return null;
}
