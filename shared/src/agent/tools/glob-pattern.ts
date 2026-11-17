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

/** The dot folders a pattern names (dotFolderParts). */
export interface DotFolders {
	/** After the first `**`: non-final dot-led parts, which a dot folder at any depth may match. */
	anyDepth: Glob[];
	/** Before it: per depth, the dot-led part a dot folder there must match, or null. */
	fixed: (Glob | null)[];
}

/**
 * The dot folders a pattern names, as scan (dot: false) enters them on Bun 1.4.3 (Morticia
 * #55579 L3, #55585 L4). Before the first `**` a dot-led part opens a dot folder at its own
 * depth. After it, a non-final dot-led part opens a matching dot folder at any depth, so a
 * `.github` part after `**` opens `.github`, while a final dot part names only files, so `**`
 * followed by `.*` opens no dot folder.
 * @param parts - The normalised pattern's parts.
 * @returns The fixed-depth and any-depth dot folder parts.
 */
export function dotFolderParts(parts: string[]): DotFolders {
	const globstar = parts.indexOf('**');
	const before = globstar === -1 ? parts : parts.slice(0, globstar);
	const after = globstar === -1 ? [] : parts.slice(globstar + 1, -1);
	return {
		anyDepth: after.filter((part) => part.startsWith('.')).map((part) => new Glob(part)),
		fixed: before.map((part) => (part.startsWith('.') ? new Glob(part) : null)),
	};
}
