// Reading `git worktree list --porcelain`, for teardown, joined holds and `aidd land` alike.

import { comparablePath } from 'aidd-shared/lib/comparablePath';

import { gitOutput } from './git-exec.ts';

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

/** Every registered worktree, or undefined when the list can't be read. */
export async function listWorktrees(projectDir: string): Promise<undefined | WorktreeEntry[]> {
	const listing = await gitOutput(projectDir, ['worktree', 'list', '--porcelain']);
	return listing === undefined ? undefined : parseWorktreeList(listing);
}
