/**
 * Cutting release notes out of the parsed changelog. The notes run from one version heading to
 * the next, or, for the oldest version, to the trailing link definitions rather than the end of
 * the file, so a Keep a Changelog footer never lands in them (Roger #100207). Definitions the
 * notes still use are copied after them, and version headings' own links never are.
 */
import type { Definition, Nodes, Root } from 'mdast';

import type { VersionHeading } from './headings.ts';

/**
 * The offset where the changelog's body ends: the start of its trailing run of top-level link
 * definitions, or the end of the text when it has none.
 * @param tree The parsed changelog.
 * @param text Its source.
 */
export function changelogBodyEnd(tree: Root, text: string): number {
	let end = text.length;
	for (let index = tree.children.length - 1; index >= 0; index -= 1) {
		const child = tree.children[index];
		if (child?.type !== 'definition' || child.position === undefined) break;
		end = child.position.start.offset ?? end;
	}
	return end;
}

/**
 * The notes between `start` and `end`, trimmed, followed by each definition they use that sits
 * outside them, copied by its source span. For a label defined twice, the first definition is the
 * one Markdown uses, so it is the one copied. A version heading's own bracket isn't a use.
 * @param tree The parsed changelog.
 * @param text Its source.
 * @param headings The changelog's version headings.
 */
export function notesBetween(
	tree: Root,
	text: string,
	start: number,
	end: number,
	headings: readonly VersionHeading[],
): string {
	const notes = text.slice(start, end).trim();
	const used = new Set<string>();
	collectUses(tree, start, end, new Set(headings.map(({ offset }) => offset)), used);
	const first = new Map<string, Definition>();
	collectDefinitions(tree, first);
	const copied: string[] = [];
	for (const { identifier, position } of first.values()) {
		if (!used.has(identifier) || position === undefined) continue;
		if (within(position.start.offset, start, end)) continue;
		copied.push(text.slice(position.start.offset, position.end.offset));
	}
	return copied.length === 0 ? notes : `${notes}\n\n${copied.join('\n')}`;
}

function within(offset: number | undefined, start: number, end: number): boolean {
	return offset !== undefined && offset >= start && offset < end;
}

// The labels the notes use: every link or image reference inside [start, end), outside the
// version headings.
function collectUses(
	node: Nodes,
	start: number,
	end: number,
	headingOffsets: ReadonlySet<number>,
	used: Set<string>,
): void {
	const offset = node.position?.start.offset;
	if (node.type === 'heading' && offset !== undefined && headingOffsets.has(offset)) return;
	if (
		(node.type === 'linkReference' || node.type === 'imageReference') &&
		within(offset, start, end)
	) {
		used.add(node.identifier);
	}
	if ('children' in node) {
		for (const child of node.children) collectUses(child, start, end, headingOffsets, used);
	}
}

// The first definition of each label, in document order.
function collectDefinitions(node: Nodes, first: Map<string, Definition>): void {
	if (node.type === 'definition' && !first.has(node.identifier)) first.set(node.identifier, node);
	if ('children' in node) {
		for (const child of node.children) collectDefinitions(child, first);
	}
}
