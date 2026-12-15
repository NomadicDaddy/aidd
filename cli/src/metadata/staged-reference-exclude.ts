import { entryAt, ownRegularFile, pathIsInside, physical } from 'aidd-shared/git/owned-git-file';
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { RepoLayout } from './staged-reference-git.ts';

// The managed block in a repository's own info/exclude that keeps the skill references aidd stages
// out of `git add`, whatever the project's .gitignore says. info/exclude lives in the common git
// dir, so the canonical checkout and every run worktree share one block. Each staging takes the
// union of the block's lines and its own paths and never prunes, so two stagings (two worktrees, or
// `aidd stage` and a run) never remove each other's lines; the set is bounded by what skills
// declare. The read-modify-write is serialized by a lock file that a waiting writer never takes
// over, and the new content is renamed into place so a crash can't leave half a block.

export const EXCLUDE_BLOCK_START = '# >>> aidd staged skill references (managed; do not edit)';
export const EXCLUDE_BLOCK_END = '# <<< aidd';

const LOCK_WAIT_MS = 5000;
const LOCK_POLL_MS = 100;

/** A repository path as an anchored ignore pattern, with git's pattern characters escaped. */
export function excludePattern(repoPath: string): string {
	return `/${repoPath.replace(/[\\*?[]/gu, (char) => `\\${char}`)}`;
}

/** The exclude file with its managed block holding the union of its lines and `patterns`. */
export function withManagedBlock(current: string, patterns: string[]): string {
	const { held, outside } = splitManagedBlock(current);
	const block = [...new Set([...held, ...patterns])].filter((line) => line.trim() !== '').sort();
	if (block.length === 0) return current;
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

async function acquireLock(lockFile: string): Promise<() => Promise<void>> {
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
					`Another staging holds ${lockFile}; aidd waited ${LOCK_WAIT_MS / 1000}s and won't take it over. If no aidd process is staging, remove that file and start again.`,
					{ cause: err },
				);
			}
			await Bun.sleep(LOCK_POLL_MS);
		}
	}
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
	await checkOwnExcludeFile(layout);
	const release = await acquireLock(`${layout.excludeFile}.aidd.lock`);
	try {
		const current = existsSync(layout.excludeFile)
			? await readFile(layout.excludeFile, 'utf8')
			: '';
		const next = withManagedBlock(current, repoPaths.map(excludePattern));
		if (next !== current) await replaceFile(layout.excludeFile, next);
	} finally {
		await release();
	}
}

/** The info folder and exclude file are the repository's own, checked before either is used. */
async function checkOwnExcludeFile(layout: RepoLayout): Promise<void> {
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
	if (!ownRegularFile(layout.excludeFile, realCommon)) {
		throw new Error(`${layout.excludeFile} is not the repository's own regular file`);
	}
}

/** Write the new content beside the file and rename it over, so a crash can't leave half of it. */
async function replaceFile(file: string, content: string): Promise<void> {
	const temp = `${file}.aidd.${process.pid}.tmp`;
	const handle = await open(temp, 'wx');
	try {
		await handle.writeFile(content);
	} finally {
		await handle.close();
	}
	await rename(temp, file);
}
