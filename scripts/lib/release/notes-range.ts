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
 * one Markdown uses, so it is the one copied, and a later definition of it inside the notes is cut
 * so the link still resolves to it there. A version heading's own bracket isn't a use.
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
	const used = new Set<string>();
	collectUses(tree, start, end, new Set(headings.map(({ offset }) => offset)), used);
	const definitions: Definition[] = [];
	collectDefinitions(tree, definitions);
	const winners = new Map<string, Definition>();
	for (const definition of definitions) {
		if (!winners.has(definition.identifier)) winners.set(definition.identifier, definition);
	}
	const copied: string[] = [];
	const imported = new Set<string>();
	for (const { identifier, position } of winners.values()) {
		if (!used.has(identifier) || position === undefined) continue;
		if (within(position.start.offset, start, end)) continue;
		copied.push(text.slice(position.start.offset, position.end.offset));
		imported.add(identifier);
	}
	// A later definition of a copied label inside the notes is inert in the changelog, but placed
	// before the copy it would win there, so it is cut (Roger #100222).
	const cuts = definitions.filter(
		({ identifier, position }) =>
			imported.has(identifier) && within(position?.start.offset, start, end),
	);
	const notes = withoutSpans(text, start, end, cuts).trim();
	return copied.length === 0 ? notes : `${notes}\n\n${copied.join('\n')}`;
}

// The text in [start, end) with each node's source span removed; the nodes are in document order.
function withoutSpans(text: string, start: number, end: number, nodes: Definition[]): string {
	let kept = '';
	let at = start;
	for (const { position } of nodes) {
		if (position?.start.offset === undefined || position.end.offset === undefined) continue;
		kept += text.slice(at, position.start.offset);
		at = position.end.offset;
	}
	return kept + text.slice(at, end);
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

// Every definition, in document order.
function collectDefinitions(node: Nodes, definitions: Definition[]): void {
	if (node.type === 'definition') definitions.push(node);
	if ('children' in node) {
		for (const child of node.children) collectDefinitions(child, definitions);
	}
}
