// What `git worktree remove` says when it refuses before deleting anything (builtin/worktree.c).
// A non-zero exit with any other message may have deleted part of the checkout or its
// registration, so callers treat it as a partial removal, never as permission to delete the rest.
// Messages are matched in English, so callers run git with LANG=C and LC_ALL=C.

const REFUSALS = [
	/cannot remove a locked working tree/,
	/contains modified or untracked files, use --force to delete it/,
	/validation failed, cannot remove working tree/,
	/is a main working tree/,
];

/**
 * Whether git's message is one it gives before it deletes anything.
 * @param stderr - What git wrote to stderr.
 * @returns True for a refusal before deletion.
 */
export function refusedBeforeDeleting(stderr: string): boolean {
	return REFUSALS.some((refusal) => refusal.test(stderr));
}
