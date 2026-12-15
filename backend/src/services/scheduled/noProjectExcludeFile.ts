import { entryAt, ownRegularFile, pathIsInside, physical } from 'aidd-shared/git/owned-git-file';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// The no-project repository's own info/exclude, which keeps .aidd out of its Git
// (noProjectRepository.ts). Every path here is checked before it is created, read or written: a
// link, an entry that cannot be inspected, or one that leads outside the repository's own .git is
// refused with nothing changed on disk. The checks themselves are shared with the cli's staged
// skill references (aidd-shared/git/owned-git-file).

export { physical } from 'aidd-shared/git/owned-git-file';

/** The pattern that keeps .aidd out of Git here, as everywhere (docs/reference/artifacts.md). */
const AIDD_EXCLUDE = '/.aidd/';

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
 * Adds the .aidd rule to an exclude file that does not hold it yet, on a line of its own.
 * @param file The repository's info/exclude.
 */
async function appendRuleOnce(file: string): Promise<void> {
	const current = existsSync(file) ? await readFile(file, 'utf8') : '';
	if (current.split(/\r?\n/u).some((line) => line.trim() === AIDD_EXCLUDE)) return;
	const separator = current === '' || current.endsWith('\n') ? '' : '\n';
	await writeFile(file, `${current}${separator}${AIDD_EXCLUDE}\n`);
}
