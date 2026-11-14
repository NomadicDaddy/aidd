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

export type NotesTabView = 'editor-refresh-failed' | 'editor' | 'loading' | 'unavailable';

/**
 * Which Notes view to render. A failed refresh keeps the cached notes (TanStack Query keeps `data`
 * on a refetch error), so the editor, its draft and the discard dialog stay, with a notice. Only a
 * load with nothing cached shows the error state (Morticia #48363).
 */
export function notesTabView(query: {
	data: unknown;
	isError: boolean;
	isLoading: boolean;
}): NotesTabView {
	if (query.isLoading) return 'loading';
	if (query.data === undefined) return 'unavailable';
	return query.isError ? 'editor-refresh-failed' : 'editor';
}

/** Whether leaving would discard text: the shown draft differs from what the server holds. */
export function notesDirty(serverContent: string | undefined, draft: string): boolean {
	return serverContent !== undefined && draft !== serverContent;
}
