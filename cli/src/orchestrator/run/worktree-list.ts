// Reading `git worktree list --porcelain`, for teardown, joined holds and `aidd land` alike.

import { comparablePath } from 'aidd-shared/lib/comparablePath';

import { gitTimed } from './git-timed.ts';

/** One `git worktree list --porcelain` entry. `branch` is the full ref, absent when detached;
 * `lockReason` is empty for a lock with no reason, absent when unlocked. */
export interface WorktreeEntry {
	branch: string | undefined;
	head: string | undefined;
	lockReason: string | undefined;
	path: string;
}

function valueOf(lines: readonly string[], key: string): string | undefined {
	const line = lines.find((item) => item === key || item.startsWith(`${key} `));
	return line === undefined ? undefined : line.slice(key.length + 1);
}

export function parseWorktreeList(listing: string): WorktreeEntry[] {
	return listing
		.split(/\r?\n\r?\n/)
		.map((block) => block.split(/\r?\n/))
		.filter((lines) => lines[0]?.startsWith('worktree '))
		.map((lines) => ({
			branch: valueOf(lines, 'branch'),
			head: valueOf(lines, 'HEAD'),
			lockReason: valueOf(lines, 'locked'),
			path: comparablePath(lines[0]!.slice('worktree '.length)),
		}));
}

/** Every registered worktree, read under teardown's deadline; undefined when the list can't be
 * read in time, which callers treat as a reason to keep what they would remove. */
export async function listWorktrees(projectDir: string): Promise<undefined | WorktreeEntry[]> {
	const listing = await gitTimed(projectDir, ['worktree', 'list', '--porcelain']);
	return listing.code === 0 ? parseWorktreeList(listing.stdout) : undefined;
}
