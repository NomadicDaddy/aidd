import { existsSync, lstatSync, realpathSync, type Stats } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { pathIsInside } from '../../paths.ts';

// The no-project repository's own info/exclude, which keeps .aidd out of its Git
// (noProjectRepository.ts). Every path here is checked before it is created, read or written: a
// link, an entry that cannot be inspected, or one that leads outside the repository's own .git is
// refused with nothing changed on disk.

/** The pattern that keeps .aidd out of Git here, as everywhere (docs/reference/artifacts.md). */
const AIDD_EXCLUDE = '/.aidd/';

/**
 * Where a path physically is, every link and junction resolved; null when it does not exist.
 * canonicalProjectPath fixes only the spelling, so ownership is judged on this instead.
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
 * Refuses the directory for the reason given.
 * @param dir The directory refused.
 * @param why What is wrong with it.
 * @throws {Error} Always.
 */
export function refuse(dir: string, why: string): never {
	throw new Error(`${dir} ${why}, so no run may start there.`);
}

/**
 * Writes the .aidd rule into the repository's own info/exclude, unless it is there already, and
 * only where that file physically lies inside the repository's own .git.
 * @param dir The canonical no-project directory, already its own repository.
 * @throws {Error} When the .git or its info folder leads anywhere else.
 */
export async function placeExclusion(dir: string): Promise<void> {
	const realGit = physical(join(dir, '.git')) ?? refuse(dir, 'lost its .git');
	const info = await ownInfoFolder(dir, realGit);
	const file = join(info, 'exclude');
	if (!ownRegularFile(file, realGit)) refuse(dir, 'has a Git exclude file that is not its own');
	await appendRuleOnce(file);
}

/**
 * What lies at `path` itself, no link followed. Only a confirmed ENOENT counts as absent: any other
 * failure to inspect it (EACCES, EPERM, ELOOP, ENOTDIR) leaves it unknown, and an unknown entry is
 * never created, read or written.
 * @param path The path to inspect.
 * @returns Its lstat, 'absent', or 'unknown'.
 */
function entryAt(path: string): 'absent' | 'unknown' | Stats {
	try {
		return lstatSync(path);
	} catch (err) {
		return err instanceof Error && 'code' in err && err.code === 'ENOENT'
			? 'absent'
			: 'unknown';
	}
}

/**
 * The repository's info folder, checked before anything is made: it is created only when lstat
 * confirms nothing is there, so a link left at that path, dangling or not, is refused without its
 * target ever being created, and it must then lie physically inside the repository's own .git.
 * @param dir The canonical no-project directory.
 * @param realGit The repository's own .git, physically.
 * @returns The info folder's path.
 * @throws {Error} When it cannot be inspected or leads outside the .git.
 */
async function ownInfoFolder(dir: string, realGit: string): Promise<string> {
	const info = join(dir, '.git', 'info');
	const entry = entryAt(info);
	if (entry === 'unknown') refuse(dir, 'has a Git info folder that cannot be inspected');
	if (entry === 'absent') await mkdir(info);
	const realInfo = physical(info);
	if (realInfo === null || !pathIsInside(realGit, realInfo)) {
		refuse(dir, 'keeps its Git exclude file outside its own .git');
	}
	return info;
}

/**
 * Whether the exclude file may be read and written: confirmed absent, or a regular file (not a
 * link) that physically lies inside the repository's own .git. Anything else, including an entry
 * that cannot be inspected, is refused before it is opened, so a link placed there can never make
 * this write a file outside the repository.
 * @param file The repository's info/exclude.
 * @param realGit The repository's own .git, physically.
 * @returns True when the file is absent or is the repository's own regular file.
 */
function ownRegularFile(file: string, realGit: string): boolean {
	const entry = entryAt(file);
	if (entry === 'absent') return true;
	if (entry === 'unknown') return false;
	// A hard link is a regular file whose path stays inside .git while its content is shared with a
	// file elsewhere, so a second link is refused too.
	if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink > 1) return false;
	const real = physical(file);
	return real !== null && pathIsInside(realGit, real);
}

/**
 * Adds the .aidd rule to an exclude file that does not hold it yet, on a line of its own.
 * @param file The repository's info/exclude.
 */
async function appendRuleOnce(file: string): Promise<void> {
	const current = existsSync(file) ? await readFile(file, 'utf8') : '';
	if (current.split(/\r?\n/u).some((line) => line.trim() === AIDD_EXCLUDE)) return;
	const separator = current === '' || current.endsWith('\n') ? '' : '\n';
	await writeFile(file, `${current}${separator}${AIDD_EXCLUDE}\n`);
}
