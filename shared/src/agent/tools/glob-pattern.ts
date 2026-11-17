/**
 * How the glob walk (glob-walk.ts) reads a pattern: its normalised form, where a walk of it starts
 * and how deep it goes, and which dot folders it names. Nothing here touches the filesystem.
 */
import { Glob } from 'bun';

const GLOB_CHARS = /[*?[\]{}!]/;

/**
 * The pattern as Glob.match reads a walked path: `/`-separated, with no empty or `.` parts, so
 * `./src/*` matches `src/a.ts` as scan's did (Morticia #55570 M2).
 * @param pattern - The glob pattern.
 * @returns The same pattern, normalised.
 */
export function normalisedPattern(pattern: string): string {
	return pattern
		.split(/[\\/]/)
		.filter((part) => part !== '' && part !== '.')
		.join('/');
}

/**
 * Where the walk starts and how deep a match can be: the pattern's leading literal folders are
 * read directly, and without `**` a match is exactly as deep as the pattern. A brace that spans a
 * `/` hides the structure, so then the walk starts at the folder and has no depth limit.
 * @param pattern - The glob pattern.
 * @returns The literal leading folders and the depth below them.
 */
export function globShape(pattern: string): { maxDepth: number; prefix: string[] } {
	if (/\{[^}]*[\\/][^}]*\}/.test(pattern)) return { maxDepth: Infinity, prefix: [] };
	const segments = pattern.split(/[\\/]/).filter((segment) => segment !== '' && segment !== '.');
	const first = segments.findIndex((segment) => GLOB_CHARS.test(segment));
	const split = first === -1 ? segments.length - 1 : first;
	const rest = segments.slice(split);
	return {
		maxDepth: rest.includes('**') ? Infinity : rest.length,
		prefix: segments.slice(0, split),
	};
}

/**
 * For each depth, the dot-led pattern part a dot folder there must match, until the first `**`;
 * null where that depth's part names no dot.
 * @param parts - The normalised pattern's parts.
 * @returns One entry per depth up to the first `**`.
 */
export function dotFolderParts(parts: string[]): (Glob | null)[] {
	const fixed = parts.indexOf('**') === -1 ? parts : parts.slice(0, parts.indexOf('**'));
	return fixed.map((part) => (part.startsWith('.') ? new Glob(part) : null));
}
