/**
 * Links inside an allowlisted directory that lead out of the repository.
 *
 * The write guard grants a path by its spelling: anything under `.aidd/` is allowed. Git does not
 * follow links, so a write through `.aidd/link/` where `link` is a junction to a folder outside the
 * checkout changed that outside file while git reported only `.aidd/link/target.txt`, an allowed
 * path, and the guard passed it (audit GIT-DESTRUCTIVE-SAFETY 1793588552). A link whose target is
 * elsewhere inside the repository is not an escape: git reports the write under the target's own
 * path, and the diff judges that path. So the boundary checked here is the repository's physical
 * root. The walk does not follow links, includes ignored children, checks each allowlisted root
 * itself, and refuses a link it cannot resolve rather than assuming it stays inside.
 */
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

/** Past this many entries the boundary is not walked but refused. */
export const MAX_ALLOWLIST_ENTRIES = 200_000;

function inside(parent: string, child: string): boolean {
	const relation = relative(parent, child);
	return relation === '' || (!relation.startsWith('..') && !isAbsolute(relation));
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
	for (const entry of allowlist) {
		if (entry.length === 0) continue;
		const start = resolve(projectDir, entry);
		const pending = [start];
		let first = true;
		while (pending.length > 0) {
			const path = pending.pop() as string;
			budget -= 1;
			if (budget < 0) return `${start} (more than ${String(MAX_ALLOWLIST_ENTRIES)} entries)`;
			let link: boolean;
			let directory: boolean;
			try {
				const stat = lstatSync(path);
				link = stat.isSymbolicLink();
				directory = stat.isDirectory();
			} catch {
				// An allowlisted root that doesn't exist yet holds nothing to write through.
				if (first) break;
				return path;
			}
			first = false;
			if (link) {
				const target = realPath(path);
				if (target === null || !inside(realProject, target)) return path;
				continue;
			}
			if (!directory) continue;
			const found = children(path);
			if (found === null) return path;
			pending.push(...found);
		}
		// A root reached through a linked ancestor (`docs` a link, `docs/notes` allowlisted).
		const realStart = realPath(start);
		if (realStart !== null && !inside(realProject, realStart)) return start;
	}
	return null;
}
