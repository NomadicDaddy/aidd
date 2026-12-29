import { entryAt, ownRegularFile, pathIsInside, physical } from 'aidd-shared/git/owned-git-file';
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { RepoLayout } from './staged-reference-git.ts';

// The managed block in a repository's own info/exclude that keeps what aidd copies into a project (the
// skill references it stages and the configured shared files) out of `git add`, whatever the
// project's .gitignore says. info/exclude lives in the common git dir, so the canonical checkout and
// every run worktree share one block. Each staging takes the union of the block's lines and its own
// paths and never prunes, so two stagings (two worktrees, or `aidd stage` and a run) never remove
// each other's lines; the set is bounded by what skills declare. Only a shared copy's line is ever
// removed again, by name (shared-copies.ts). The read-modify-write is serialized by a lock file that a waiting writer never takes
// over, and the new content is renamed into place so a crash can't leave half a block.

export const EXCLUDE_BLOCK_START = '# >>> aidd staged skill references (managed; do not edit)';
export const EXCLUDE_BLOCK_END = '# <<< aidd';

const LOCK_WAIT_MS = 5000;
const LOCK_POLL_MS = 100;

/** A repository path as an anchored ignore pattern, with git's pattern characters escaped. */
export function excludePattern(repoPath: string): string {
	return `/${repoPath.replace(/[\\*?[]/gu, (char) => `\\${char}`)}`;
}

/** The exclude file with its managed block holding its lines and `patterns`, without `removed`. */
export function withManagedBlock(
	current: string,
	patterns: string[],
	removed: string[] = [],
): string {
	const { held, outside } = splitManagedBlock(current);
	const kept = held.filter((line) => !removed.includes(line));
	const block = [...new Set([...kept, ...patterns])].filter((line) => line.trim() !== '').sort();
	if (block.length === 0) {
		if (kept.length === held.length) return current;
		return outside.length === 0 ? '' : `${outside.join('\n')}\n`;
	}
	return `${[...outside, EXCLUDE_BLOCK_START, ...block, EXCLUDE_BLOCK_END].join('\n')}\n`;
}

/** The exclude file's lines split into the managed block's and everyone else's. */
function splitManagedBlock(current: string): { held: string[]; outside: string[] } {
	const lines = current === '' ? [] : current.replace(/\r?\n$/u, '').split(/\r?\n/u);
	const start = lines.indexOf(EXCLUDE_BLOCK_START);
	const end = start === -1 ? -1 : lines.indexOf(EXCLUDE_BLOCK_END, start + 1);
	if (start === -1 || end === -1) return { held: [], outside: lines };
	return {
		held: lines.slice(start + 1, end),
		outside: [...lines.slice(0, start), ...lines.slice(end + 1)],
	};
}

/** Takes `lockFile`, waiting for its holder, and returns the call that gives it back. */
export async function acquireLock(lockFile: string): Promise<() => Promise<void>> {
	const deadline = Date.now() + LOCK_WAIT_MS;
	for (;;) {
		try {
			const handle = await open(lockFile, 'wx');
			await handle.close();
			return async () => {
				await unlink(lockFile).catch(() => undefined);
			};
		} catch (err) {
			const exists = err instanceof Error && 'code' in err && err.code === 'EEXIST';
			if (!exists) throw err;
			if (Date.now() >= deadline) {
				throw new Error(
					`Another aidd process holds ${lockFile}; aidd waited ${LOCK_WAIT_MS / 1000}s and won't take it over. If no aidd process is starting a run or staging, remove that file and start again.`,
					{ cause: err },
				);
			}
			await Bun.sleep(LOCK_POLL_MS);
		}
	}
}

/** The lock every change to the repository's managed block is made under. */
export function excludeLockFile(layout: RepoLayout): string {
	return `${layout.excludeFile}.aidd.lock`;
}

/**
 * Adds `repoPaths` to the managed block of the repository's own info/exclude. Every path is checked
 * first: the info folder and the file must lie physically inside the common git dir, and the file
 * must be absent or a regular file with one link.
 */
export async function excludeStagedReferences(
	layout: RepoLayout,
	repoPaths: string[],
): Promise<void> {
	if (repoPaths.length === 0) return;
	await checkOwnInfoDir(layout);
	const release = await acquireLock(excludeLockFile(layout));
	try {
		await editManagedBlock(layout, { add: repoPaths });
	} finally {
		await release();
	}
}

/** Adds and removes the lines of these repository paths. The caller holds the exclude lock. */
export async function editManagedBlock(
	layout: RepoLayout,
	{ add = [], remove = [] }: { add?: string[]; remove?: string[] },
): Promise<void> {
	if (add.length === 0 && remove.length === 0) return;
	await checkOwnInfoFile(layout, layout.excludeFile);
	const current = existsSync(layout.excludeFile)
		? await readFile(layout.excludeFile, 'utf8')
		: '';
	const next = withManagedBlock(current, add.map(excludePattern), remove.map(excludePattern));
	if (next !== current) await replaceFile(layout.excludeFile, next);
}

/** The info folder is the repository's own, created when it is absent. Returns the physical path
 * of the common git dir. */
export async function checkOwnInfoDir(layout: RepoLayout): Promise<string> {
	const realCommon = physical(layout.commonDir);
	if (realCommon === null) throw new Error(`${layout.commonDir} cannot be resolved`);
	const info = dirname(layout.excludeFile);
	const infoEntry = entryAt(info);
	if (infoEntry === 'unknown') throw new Error(`${info} cannot be inspected`);
	if (infoEntry === 'absent') await mkdir(info);
	const realInfo = physical(info);
	if (realInfo === null || !pathIsInside(realCommon, realInfo)) {
		throw new Error(`${info} lies outside the repository's own git dir`);
	}
	return realCommon;
}

/** A file in the info folder is the repository's own, checked before it is read or written. */
export async function checkOwnInfoFile(layout: RepoLayout, file: string): Promise<void> {
	if (!ownRegularFile(file, await checkOwnInfoDir(layout))) {
		throw new Error(`${file} is not the repository's own regular file`);
	}
}

/** Write the new content beside the file and rename it over, so a crash can't leave half of it. */
export async function replaceFile(file: string, content: string): Promise<void> {
	const temp = `${file}.aidd.${process.pid}.tmp`;
	const handle = await open(temp, 'wx');
	try {
		await handle.writeFile(content);
	} finally {
		await handle.close();
	}
	await rename(temp, file);
}
