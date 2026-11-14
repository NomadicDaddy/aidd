/**
 * The Notes editor's draft after the server content changes. Only an untouched draft follows the
 * server: before the first sync there is nothing to keep, and a draft still equal to the last
 * synced content has no edits. Text typed while a save was in flight stays, and stays dirty.
 */
export function syncedNotesDraft(
	draft: string,
	syncedContent: string | undefined,
	serverContent: string,
): string {
	return syncedContent === undefined || draft === syncedContent ? serverContent : draft;
}

/** Whether leaving would discard text: the shown draft differs from what the server holds. */
export function notesDirty(serverContent: string | undefined, draft: string): boolean {
	return serverContent !== undefined && draft !== serverContent;
}
