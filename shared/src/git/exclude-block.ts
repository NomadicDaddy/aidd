// The managed block in a repository's own info/exclude: which lines are aidd's, and which paths they
// hide. The CLI writes it (cli/src/metadata/staged-reference-exclude.ts); every step that deletes a
// run's worktree reads it, because what it hides shows in no `git status`.

export const EXCLUDE_BLOCK_START = '# >>> aidd staged skill references (managed; do not edit)';
export const EXCLUDE_BLOCK_END = '# <<< aidd';

/**
 * A repository path as an anchored ignore pattern, with git's pattern characters escaped.
 * @param repoPath - The path below the repository's root, with `/`.
 * @returns The pattern.
 */
export function excludePattern(repoPath: string): string {
	return `/${repoPath.replace(/[\\*?[]/gu, (char) => `\\${char}`)}`;
}

/**
 * Splits an exclude file's lines into the managed block's and everyone else's.
 * @param current - The file's text.
 * @returns The lines the block holds, and those outside it.
 */
export function splitManagedBlock(current: string): { held: string[]; outside: string[] } {
	const lines = current === '' ? [] : current.replace(/\r?\n$/u, '').split(/\r?\n/u);
	const start = lines.indexOf(EXCLUDE_BLOCK_START);
	const end = start === -1 ? -1 : lines.indexOf(EXCLUDE_BLOCK_END, start + 1);
	if (start === -1 || end === -1) return { held: [], outside: lines };
	return {
		held: lines.slice(start + 1, end),
		outside: [...lines.slice(0, start), ...lines.slice(end + 1)],
	};
}

/**
 * Whether a path lies in an `.aidd` folder. The block's lines for such paths are mostly for the skill
 * references aidd stages there, and only the list of shared copies says which one is a shared file's.
 * @param path - A path with `/`.
 * @returns True below an `.aidd` folder, the root's or a nested one.
 */
export function isInMetadataFolder(path: string): boolean {
	return path.split('/').includes('.aidd');
}

/**
 * The paths the managed block hides.
 * @param current - The exclude file's text.
 * @returns The paths below the repository's root, with `/`.
 */
export function pathsHiddenByBlock(current: string): string[] {
	return splitManagedBlock(current)
		.held.map((line) => line.replace(/^\//u, '').replace(/\\([\\*?[])/gu, '$1'))
		.filter((path) => path !== '');
}
