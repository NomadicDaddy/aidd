/**
 * What counts as a repository's Git folder, for the file tools and the bash policy alike.
 *
 * A file placed there runs or decides later: a hook runs at the next commit, and the config can name
 * a program for Git to start. Neither passes the checks for commands, so write_file and edit_file
 * refuse the folder, as the bash policy does (shell-policy-git-dir.ts).
 *
 * Not covered: a second hard link to a file in the folder, which no path gives away.
 */

import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { pathIsInside, physical } from '../../git/owned-git-file.ts';
import { danglingLinkTarget, MAX_LINK_HOPS, resolveRealRoot } from './constants.ts';

/**
 * `.git` as a file system may read it: in any letter case, under its short name `git~1`, or with a
 * stream (`.git::$INDEX_ALLOCATION`). With a trailing dot or space it is another file, for the file
 * tools and in Git Bash.
 */
const GIT_FOLDER_NAME = /^(?:\.git|git~1)(?::.*)?$/i;

/** Whether one path segment names a Git folder, or the `.git` file of a linked worktree. */
export function isGitFolderName(segment: string): boolean {
	return GIT_FOLDER_NAME.test(segment);
}

/**
 * The refusal for writing a path in a Git folder, or null. Both the path as given and the place it
 * really leads to are judged, so a link, a short name or `..` changes nothing.
 * @param path The absolute path, already known to be inside the boundary.
 * @param cwd The run's working directory.
 * @param root The boundary.
 * @returns The refusal, or null when the path is in no Git folder.
 */
export function gitFolderRefusal(path: string, cwd: string, root: string): null | string {
	const real = realTarget(path);
	const inGitFolder =
		namesGitFolder(path, [resolve(root), resolveRealRoot(root)]) ||
		namesGitFolder(real, [physical(root) ?? resolve(root)]) ||
		ownGitFolders(cwd).some((folder) => pathIsInside(folder, real));
	return inGitFolder
		? `ERROR: ${path} is inside a repository's .git folder, which holds its history, hooks and configuration; change repository state with git commands instead`
		: null;
}

/** Whether a segment below the root names a Git folder. What lies above the root doesn't count. */
function namesGitFolder(path: string, roots: readonly string[]): boolean {
	const root = roots.find((candidate) => pathIsInside(candidate, path));
	const below = root === undefined ? path : relative(root, path);
	return below.split(/[\\/]/).some(isGitFolderName);
}

/**
 * Where a write to the path would land: its nearest existing folder with every link and short name
 * resolved, then the rest. A link whose target doesn't exist yet is followed too, because a write
 * through it creates that target.
 */
function realTarget(path: string, hops = 0): string {
	let existing = path;
	while (true) {
		const rest = relative(existing, path);
		const linked = danglingLinkTarget(existing);
		if (linked !== null && hops < MAX_LINK_HOPS) {
			return realTarget(resolve(linked, rest), hops + 1);
		}
		const real = physical(existing);
		if (real !== null) return resolve(real, rest);
		const parent = dirname(existing);
		if (parent === existing) return path;
		existing = parent;
	}
}

/**
 * The Git folders of the repository the run works in, physically: `.git` itself or, where that is a
 * file, the folder it names, and the main repository's folder behind a linked worktree.
 */
function ownGitFolders(cwd: string): string[] {
	let folder = resolveRealRoot(cwd);
	while (physical(join(folder, '.git')) === null) {
		const parent = dirname(folder);
		if (parent === folder) return [];
		folder = parent;
	}
	const pointer = firstLine(join(folder, '.git'))?.match(/^gitdir:\s*(.+)$/)?.[1];
	const gitFolder = resolve(folder, pointer ?? '.git');
	const common = resolve(gitFolder, firstLine(join(gitFolder, 'commondir')) ?? '.');
	return [gitFolder, common].map((candidate) => physical(candidate) ?? candidate);
}

/** The file's first line, or null when it is missing, a folder or unreadable. */
function firstLine(file: string): null | string {
	try {
		return readFileSync(file, 'utf8').split('\n')[0]?.trim() ?? null;
	} catch {
		return null;
	}
}
