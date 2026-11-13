/**
 * Links inside an allowlisted directory that lead out of the repository.
 *
 * The write guard grants a path by its spelling: anything under `.aidd/` is allowed. Git does not
 * follow links, so a write through `.aidd/link/` where `link` is a junction to a folder outside the
 * checkout changed that outside file while git reported only `.aidd/link/target.txt`, an allowed
 * path, and the guard passed it (audit GIT-DESTRUCTIVE-SAFETY 1793588552). A link whose target is
 * elsewhere inside the repository is not an escape: git reports the write under the target's own
 * path, and the diff judges that path. So the boundary checked here is the repository's physical
 * root. The walk includes ignored children, checks each allowlisted root itself (or, while it
 * doesn't exist, its nearest existing ancestor), follows an in-repository link into its target once
 * so a second link in there is seen, refuses a file with more than one hard link, and refuses a
 * link it cannot resolve rather than assuming it stays inside.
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
 * One entry of the walk. A symbolic link or junction escapes when it resolves outside the
 * repository or not at all. A file with more than one hard link escapes too: its other name can
 * be anywhere on the volume, and a write through `.aidd/h.txt` changed `outside/secret.txt` with
 * no reparse point to see (Morticia, 75b5022e). A link that stays inside the repository is
 * followed, once per target: a write through `.aidd/inside/escape` reaches whatever `escape` leads
 * to inside the linked folder, so that folder is walked too (Roger, 75b5022e).
 */
function readEntry(path: string, realProject: string, visited: Set<string>): Entry {
	let stat;
	try {
		stat = lstatSync(path);
	} catch {
		return { escape: true };
	}
	if (stat.isSymbolicLink()) {
		const target = realPath(path);
		if (target === null || !inside(realProject, target)) return { escape: true };
		if (visited.has(target)) return { escape: false };
		visited.add(target);
		return { children: [target] };
	}
	if (!stat.isDirectory()) return { escape: stat.nlink > 1 };
	const found = children(path);
	return found === null ? { escape: true } : { children: found };
}

/**
 * The first allowlisted path that is, or holds, a link leading out of the repository.
 * @param projectDir The repository root.
 * @param allowlist Normalized relative entries (`.aidd`, `docs/notes`).
 * @returns Null when every link stays inside, or the path that escapes or can't be checked.
 */
export function escapingAllowlistLink(projectDir: string, allowlist: string[]): null | string {
	const realProject = realPath(projectDir);
	if (realProject === null) return projectDir;
	let budget = MAX_ALLOWLIST_ENTRIES;
	const visited = new Set<string>();
	for (const entry of allowlist) {
		if (entry.length === 0) continue;
		const start = resolve(projectDir, entry);
		// A root that doesn't exist yet is created where its nearest existing ancestor leads, so
		// `docs/notes` under a `docs` junction out of the repository is refused before the run.
		const existing = nearestExisting(start);
		const realExisting = realPath(existing);
		if (realExisting === null || !inside(realProject, realExisting)) return existing;
		if (existing !== start) continue;
		const pending = [start];
		while (pending.length > 0) {
			const path = pending.pop() as string;
			budget -= 1;
			if (budget < 0) return `${start} (more than ${String(MAX_ALLOWLIST_ENTRIES)} entries)`;
			const read = readEntry(path, realProject, visited);
			if ('escape' in read) {
				if (read.escape) return path;
				continue;
			}
			pending.push(...read.children);
		}
	}
	return null;
}
