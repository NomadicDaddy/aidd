import type { ExecutionIdentityKind } from '../../lib/executionIdentity.ts';

/**
 * The default variant's per-field width rules, in the established shrink order.
 *
 * Reasoning keeps no floor, so it can never take the model's room. In a narrow host it used to
 * shrink until the Gauge icon stood beside a clipped sliver of one glyph. Instead, its segment is
 * a reversed wrapping row held to one line: the text comes first in the DOM and paints after the
 * icon, so once both no longer fit, the icon wraps to the hidden second line and the text truncates
 * with an ellipsis in the room the icon gave back. `REASONING_TEXT_CLASS` keeps the text at the
 * segment's start when the wrap leaves it room to spare.
 */
export const DEFAULT_KIND_CLASS: Partial<Record<ExecutionIdentityKind, string>> = {
	backend: 'shrink-0',
	model: 'min-w-[4.5rem]',
	reasoning:
		'max-w-32 shrink-[2] max-h-6 flex-row-reverse flex-wrap content-start overflow-hidden',
};

export const REASONING_TEXT_CLASS = 'mr-auto';
