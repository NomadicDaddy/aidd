/**
 * The changelog's version headings, as Markdown parses them. Release parity, the notes' range and
 * the mention check all take their boundaries from here, so a heading-shaped line inside a code
 * block is never a boundary and the notes are cut from the document the check reads (Roger
 * #100038).
 */
import type { Heading, PhrasingContent, Root } from 'mdast';

export interface VersionHeading {
	/** The bracketed label: a version such as `3.9.1`, or `Unreleased`. */
	label: string;
	line: number;
	/** The heading's offset in the source, at the start of its line. */
	offset: number;
}

const LABEL = /^\[([^\]]+)\]/u;

/**
 * The top-level `## [label]` headings of a parsed changelog, in document order.
 * @param tree The parsed changelog.
 */
export function versionHeadings(tree: Root): VersionHeading[] {
	const headings: VersionHeading[] = [];
	for (const child of tree.children) {
		if (child.type !== 'heading' || child.depth !== 2) continue;
		const label = LABEL.exec(headingText(child))?.[1];
		const start = child.position?.start;
		if (label !== undefined && start?.offset !== undefined) {
			headings.push({ label, line: start.line, offset: start.offset });
		}
	}
	return headings;
}

function headingText(heading: Heading): string {
	return phrasingText(heading.children);
}

// A heading's visible text. A bracket whose label the changelog defines, as Keep a Changelog does
// with `[3.1.0]: https://…` at the foot, parses as a linkReference, shortcut, collapsed or full,
// and reads back as `[` its text `]`, the same as an undefined one.
function phrasingText(nodes: readonly PhrasingContent[]): string {
	return nodes
		.map((node) => {
			if (node.type === 'linkReference') return `[${phrasingText(node.children)}]`;
			return 'value' in node ? node.value : '';
		})
		.join('');
}
