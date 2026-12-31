import type { FocusEvent } from 'react';

/**
 * Brings a field that takes the cursor into view with its scroll margin. The browser's own
 * scrolling on focus leaves the margin out, so a bar at the bottom of the page covered the field.
 */
export function showFocusedField({ currentTarget }: FocusEvent<HTMLTextAreaElement>): void {
	currentTarget.scrollIntoView({ block: 'nearest' });
}
