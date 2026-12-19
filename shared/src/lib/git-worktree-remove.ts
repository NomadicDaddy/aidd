// Every `git worktree remove` aidd runs starts with these arguments. A run's checkout can hold
// paths longer than Windows' 260-character limit (dependency trees, deep `.aidd` reports), and
// without core.longpaths git deletes part of the checkout and then stops with "Filename too
// long" (keep.md run 13). A source guard test refuses any other spelling of the call.
export const worktreeRemoveArgs: readonly string[] = [
	'-c',
	'core.longpaths=true',
	'worktree',
	'remove',
];
