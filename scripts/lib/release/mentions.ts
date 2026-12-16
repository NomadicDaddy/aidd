/**
 * Bare @mentions in release notes. GitHub renders a bare `@name` in a release body as a mention of
 * that account: it links it, notifies it and lists it among the release's contributors. A scoped
 * package name such as `@tanstack/react-query` in changelog prose would do that to strangers.
 *
 * The rule is Summon's (34ddb68), so the fleet has one: parse the Markdown and check only its text
 * nodes. CommonMark then decides what is prose. A code span cannot cross a paragraph break, a
 * character reference such as `&#64;foo` reaches the text as `@foo`, and a fence inside a list or
 * blockquote is code. The pattern leaves email addresses and path-like text (`/@x`) alone.
 */
import type { Heading, Nodes } from 'mdast';

import { fromMarkdown } from 'mdast-util-from-markdown';

export interface BareMention {
	/** The version heading the mention sits under, such as `[3.9.1]`, or undefined above them. */
	heading: string | undefined;
	line: number;
	mention: string;
}

interface VersionHeading {
	line: number;
	text: string;
}

const MENTION = /(?<![\w./@+-])@[a-z\d][a-z\d-]*/giu;
const VERSION_HEADING = /^\[[^\]]+\]/u;

/**
 * Every bare @mention in a Markdown document's prose, in document order.
 * @param markdown The whole document.
 */
export function findBareMentions(markdown: string): BareMention[] {
	const tree = fromMarkdown(markdown);
	const headings = versionHeadings(tree.children);
	const found: BareMention[] = [];
	const pending: Nodes[] = [tree];
	while (pending.length > 0) {
		const node = pending.pop();
		if (node?.type === 'text') {
			const startLine = node.position?.start.line ?? 1;
			for (const match of node.value.matchAll(MENTION)) {
				const line = startLine + node.value.slice(0, match.index).split('\n').length - 1;
				found.push({ heading: headingAbove(headings, line), line, mention: match[0] });
			}
		} else if (node !== undefined && 'children' in node) {
			// Reversed, so the stack pops them in document order.
			pending.push(...[...node.children].reverse());
		}
	}
	return found;
}

// The top-level `## [x.y.z]` headings with their lines. Only the parsed headings count, so a
// heading-shaped line inside a code block cannot claim a later finding (Roger #99974).
function versionHeadings(children: Nodes[]): VersionHeading[] {
	const headings: VersionHeading[] = [];
	for (const child of children) {
		if (child.type !== 'heading' || child.depth !== 2) continue;
		const text = headingText(child).match(VERSION_HEADING)?.[0];
		const line = child.position?.start.line;
		if (text !== undefined && line !== undefined) headings.push({ line, text });
	}
	return headings;
}

function headingText(heading: Heading): string {
	return heading.children.map((child) => ('value' in child ? child.value : '')).join('');
}

function headingAbove(headings: VersionHeading[], line: number): string | undefined {
	let owner: string | undefined;
	for (const heading of headings) {
		if (heading.line > line) break;
		owner = heading.text;
	}
	return owner;
}
