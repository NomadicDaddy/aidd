import { describe, expect, test } from 'bun:test';

import { shouldBlockUnsavedNavigation } from '../../frontend/src/hooks/useUnsavedGuard.ts';
import {
	notesDirty,
	notesTabView,
	syncedNotesDraft,
} from '../../frontend/src/pages/projects/detail/notesDraft.ts';

// audit-frontend-1793586741-leaving-the-notes-tab-silently-discards-unsaved-text: the Notes draft
// lives only in component state, and the tab unmounts on a sibling-tab change. NotesTab now feeds
// notesDirty into useUnsavedGuard, so a dirty draft blocks tab, project and page navigation.
const notes = { pathname: '/projects/aidd', search: '?tab=notes' };

describe('Notes unsaved-text guard', () => {
	test('a dirty draft blocks a sibling-tab change, another project and another page', () => {
		const dirty = notesDirty('saved', 'saved plus a canary');
		expect(dirty).toBe(true);
		expect(
			shouldBlockUnsavedNavigation(dirty, notes, {
				pathname: '/projects/aidd',
				search: '?tab=overview',
			}),
		).toBe(true);
		expect(
			shouldBlockUnsavedNavigation(dirty, notes, {
				pathname: '/projects/other',
				search: '?tab=notes',
			}),
		).toBe(true);
		expect(shouldBlockUnsavedNavigation(dirty, notes, { pathname: '/runs', search: '' })).toBe(
			true,
		);
	});

	test('a clean draft, or notes not loaded yet, never blocks', () => {
		expect(notesDirty('saved', 'saved')).toBe(false);
		expect(notesDirty(undefined, '')).toBe(false);
		expect(
			shouldBlockUnsavedNavigation(notesDirty('saved', 'saved'), notes, {
				pathname: '/runs',
				search: '',
			}),
		).toBe(false);
	});

	test('the first load seeds the draft, and an untouched draft follows a refetch', () => {
		expect(syncedNotesDraft('', undefined, 'from disk')).toBe('from disk');
		expect(syncedNotesDraft('v1', 'v1', 'v2')).toBe('v2');
	});

	test('after a successful save the guard releases: the saved draft matches the server', () => {
		// The editor held "v1 edited", saved it; the server now returns "v1 edited".
		const draft = syncedNotesDraft('v1 edited', 'v1', 'v1 edited');
		expect(draft).toBe('v1 edited');
		expect(notesDirty('v1 edited', draft)).toBe(false);
	});

	test('text typed while a save was in flight is kept and stays dirty', () => {
		// "v1 edited" was saved; meanwhile the operator typed " and more".
		const draft = syncedNotesDraft('v1 edited and more', 'v1', 'v1 edited');
		expect(draft).toBe('v1 edited and more');
		expect(notesDirty('v1 edited', draft)).toBe(true);
	});

	// Morticia #48363: a failed refetch keeps `data`; showing the error state then hid the editor
	// and its discard dialog while the guard stayed armed, so every tab click looked dead.
	test('a failed refresh keeps the editor and its dialog; only an empty load shows the error', () => {
		const cached = { content: 'v1' };
		expect(notesTabView({ data: cached, isError: true, isLoading: false })).toBe(
			'editor-refresh-failed',
		);
		expect(notesTabView({ data: cached, isError: false, isLoading: false })).toBe('editor');
		expect(notesTabView({ data: undefined, isError: true, isLoading: false })).toBe(
			'unavailable',
		);
		expect(notesTabView({ data: undefined, isError: false, isLoading: true })).toBe('loading');
	});
});
