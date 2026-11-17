/**
 * Links inside an allowlisted directory that lead out of it.
 *
 * The write guard grants a path by its spelling: anything under `.aidd/` is allowed. A write
 * through `.aidd/link/` where `link` is a junction to a folder outside the checkout changed that
 * outside file while git reported only `.aidd/link/target.txt`, an allowed path, and the guard
 * passed it (audit GIT-DESTRUCTIVE-SAFETY 1793588552). A target elsewhere in the repository is no
 * safer: Git for Windows lists a write through `.aidd/g` → `.git` as `.aidd/g/probe.txt`, and an
 * ignored target is never listed at all (Morticia, 4e41da5c). So the boundary is the allowlisted
 * folder itself: every link in it must resolve inside the same folder, and the folder must be
 * reached through no link. The walk includes ignored children, checks a missing folder's nearest
 * existing ancestor, refuses a file with more than one hard link, and refuses a link it cannot
 * resolve rather than assuming it stays inside.
 */
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Past this many entries the boundary is not walked but refused. */
export const MAX_ALLOWLIST_ENTRIES = 200_000;

/** `..cache` is a folder name, not a step up: only `..` alone or before a separator leaves. */
function inside(parent: string, child: string): boolean {
	const relation = relative(parent, child);
	if (isAbsolute(relation)) return false;
	return relation !== '..' && !relation.startsWith(`..${sep}`) && !relation.startsWith('../');
}

/** The real path as the operating system resolves it; the JavaScript one keeps 8.3 names. */
function realPath(path: string): null | string {
	try {
		return realpathSync.native(path);
	} catch {
		return null;
	}
}

/** The entries of a directory, as paths; null when it can't be read. */
function children(path: string): null | string[] {
	try {
		return readdirSync(path).map((name) => join(path, name));
	} catch {
		return null;
	}
}

/** Whether anything, a dangling link included, is at the path. */
function present(path: string): boolean {
	try {
		lstatSync(path);
		return true;
	} catch {
		return false;
	}
}

/** The path itself if anything is there, else its nearest ancestor that is. */
function nearestExisting(path: string): string {
	let current = path;
	while (!present(current)) {
		const parent = dirname(current);
		if (parent === current) return current;
		current = parent;
	}
	return current;
}

type Entry = { children: string[] } | { escape: boolean };

/**
 * One entry of the walk. A symbolic link or junction escapes unless it resolves inside the same
 * allowlisted folder, whose own tree the walk already covers. A file with more than one hard link
 * escapes too: its other name can be anywhere on the volume, and a write through `.aidd/h.txt`
 * changed `outside/secret.txt` with no reparse point to see (Morticia, 75b5022e).
 */
function readEntry(path: string, realAllowed: string): Entry {
	let stat;
	try {
		stat = lstatSync(path);
	} catch {
		return { escape: true };
	}
	if (stat.isSymbolicLink()) {
		const target = realPath(path);
		return { escape: target === null || !inside(realAllowed, target) };
	}
	if (!stat.isDirectory()) return { escape: stat.nlink > 1 };
	const found = children(path);
	return found === null ? { escape: true } : { children: found };
}

/** Whether two real paths are the same, ignoring case where the file system does. */
function samePath(left: string, right: string): boolean {
	return process.platform === 'win32'
		? left.toLowerCase() === right.toLowerCase()
		: left === right;
}

/** The first escaping path in one existing allowlisted folder, or null; past the budget, it. */
function walkFolder(start: string, realAllowed: string, budget: { left: number }): null | string {
	const pending = [start];
	while (pending.length > 0) {
		const path = pending.pop() as string;
		budget.left -= 1;
		if (budget.left < 0) return `${start} (more than ${String(MAX_ALLOWLIST_ENTRIES)} entries)`;
		const read = readEntry(path, realAllowed);
		if ('escape' in read) {
			if (read.escape) return path;
			continue;
		}
		pending.push(...read.children);
	}
	return null;
}

/**
 * The first allowlisted path that is, or holds, a link leading out of its allowlisted folder.
 * @param projectDir The repository root.
 * @param allowlist Normalized relative entries (`.aidd`, `docs/notes`).
 * @returns Null when every link stays inside, or the path that escapes or can't be checked.
 */
export function escapingAllowlistLink(projectDir: string, allowlist: string[]): null | string {
	const realProject = realPath(projectDir);
	if (realProject === null) return projectDir;
	const budget = { left: MAX_ALLOWLIST_ENTRIES };
	for (const entry of allowlist) {
		const escape = entryEscape(projectDir, realProject, entry, budget);
		if (escape !== null) return escape;
	}
	return null;
}

/** One allowlist entry's escaping path, as `escapingAllowlistLink` reads it, or null. */
function entryEscape(
	projectDir: string,
	realProject: string,
	entry: string,
	budget: { left: number },
): null | string {
	if (entry.length === 0) return null;
	const start = resolve(projectDir, entry);
	// The folder, or while it doesn't exist its nearest existing ancestor, must be where its
	// spelling says: reached through no link at all, so `.aidd` as a junction to `.git`, or
	// `docs/notes` under a `docs` junction, is refused before anything runs.
	const existing = nearestExisting(start);
	const realExisting = realPath(existing);
	const spelled = resolve(realProject, relative(resolve(projectDir), existing));
	if (realExisting === null || !samePath(realExisting, spelled)) return existing;
	if (existing !== start) return null;
	return walkFolder(start, realExisting, budget);
}
