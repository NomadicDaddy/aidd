import { lstatSync, realpathSync, type Stats } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

// Checks for writing a file that belongs to a repository's own .git, such as info/exclude. Every
// path is inspected before it is created, read or written: a link, an entry that cannot be
// inspected, or one that leads outside the repository's own .git is refused. The no-project
// repository's exclusion (backend) and staged skill references (cli) both write through these.

/**
 * Whether `candidate` lies at or under `parent`, both resolved. On Windows, `relative()` returns an
 * absolute path for two different drives, which is never inside.
 * @param parent The containing directory.
 * @param candidate The path to test.
 * @returns True when the candidate is the parent or lies under it.
 */
export function pathIsInside(parent: string, candidate: string): boolean {
	const relation = relative(resolve(parent), resolve(candidate));
	if (relation === '') return true;
	if (isAbsolute(relation)) return false;
	return !relation.startsWith('..') && !relation.startsWith('..\\');
}

/**
 * Where a path physically is, every link and junction resolved; null when it does not exist.
 * @param path The path to resolve.
 * @returns Its physical path, or null.
 */
export function physical(path: string): null | string {
	try {
		return realpathSync.native(path);
	} catch {
		return null;
	}
}

/**
 * What lies at `path` itself, no link followed. Only a confirmed ENOENT counts as absent: any other
 * failure to inspect it (EACCES, EPERM, ELOOP, ENOTDIR) leaves it unknown, and an unknown entry is
 * never created, read or written.
 * @param path The path to inspect.
 * @returns Its lstat, 'absent', or 'unknown'.
 */
export function entryAt(path: string): 'absent' | 'unknown' | Stats {
	try {
		return lstatSync(path);
	} catch (err) {
		return err instanceof Error && 'code' in err && err.code === 'ENOENT'
			? 'absent'
			: 'unknown';
	}
}

/**
 * Whether a file may be read and written: confirmed absent, or a regular file (not a link, and with
 * no second hard link) that physically lies inside `realGit`. Anything else, including an entry that
 * cannot be inspected, is refused before it is opened, so a link placed there can never make a
 * write land outside the repository.
 * @param file The file under the repository's .git.
 * @param realGit The repository's own .git (or common dir), physically.
 * @returns True when the file is absent or is the repository's own regular file.
 */
export function ownRegularFile(file: string, realGit: string): boolean {
	const entry = entryAt(file);
	if (entry === 'absent') return true;
	if (entry === 'unknown') return false;
	if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink > 1) return false;
	const real = physical(file);
	return real !== null && pathIsInside(realGit, real);
}
