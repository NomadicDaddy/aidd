/**
 * The glob tool's own walk: one folder read at a time, so a stop ends the work, not only the wait
 * for it.
 *
 * Bun.Glob's scan runs natively, and a stopped caller can only stop waiting: the walk goes on in
 * the background, and even a worker running it took seconds to close once terminated (Roger,
 * mail 08036b4b, b6fa29b8 review). So the folders are read here, each read raced against the
 * stop, and no read starts once it has settled. Bun.Glob still decides what matches
 * (Glob.match), but match ignores the dot rule scan applied, so dot entries are skipped here unless
 * the pattern names one.
 *
 * Containment does not trust an entry's type: on Windows a junction's entry reads as a plain
 * folder. Every folder, the start folder included, is entered only when its real path is inside
 * the workspace's real root, each real folder once, so a link loop ends. One that leads out is
 * counted and never read. Each match also passes resolveWorkspacePath, which catches a file link
 * that leads out.
 */
import type { Dirent } from 'node:fs';

import { Glob } from 'bun';
import { readdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';

import { resolveRealRoot, resolveWorkspacePath } from './constants.ts';

export type ReadDirectory = (dir: string) => Promise<Dirent[]>;

export interface GlobWalkPlan {
	cap: number;
	/** The resolved folder the pattern is relative to. */
	dir: string;
	pattern: string;
	/** That folder as the caller spelled it, relative to the workspace. */
	searchRel: string;
	workspace: string;
}

export interface GlobWalk {
	matches: string[];
	/** Whether a stop ended the walk before it finished. */
	stopped: boolean;
	/** Folders and files that lead outside the workspace, left out unread. */
	withheld: number;
}

interface Folder {
	depth: number;
	path: string;
	rel: string[];
}

interface WalkState {
	glob: Glob;
	maxDepth: number;
	plan: GlobWalkPlan;
	realRoot: string;
	result: GlobWalk;
	seen: Set<string>;
	showDots: boolean;
	/** Set once the stop settles; no read starts after it. */
	stopping: boolean;
}

const GLOB_CHARS = /[*?[\]{}!]/;

const readDirectory: ReadDirectory = (dir) => readdir(dir, { withFileTypes: true });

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
 * The next folder's entries, or null once the walk has to stop. A folder that can't be read has
 * none. A read still in flight when the stop settles is not waited for.
 */
async function readFolder(
	state: WalkState,
	path: string,
	read: ReadDirectory,
	stopped: Promise<unknown>,
): Promise<Dirent[] | null> {
	if (state.stopping) return null;
	const entries = await Promise.race([
		read(path).catch(() => [] as Dirent[]),
		stopped.then(() => null),
	]);
	return state.stopping ? null : entries;
}

/** A folder or file, following a link to see which; null for anything else. */
async function entryKind(entry: Dirent, path: string): Promise<'dir' | 'file' | null> {
	if (entry.isDirectory()) return 'dir';
	if (entry.isFile()) return 'file';
	if (!entry.isSymbolicLink()) return null;
	const target = await stat(path).catch(() => null);
	if (target === null) return null;
	return target.isDirectory() ? 'dir' : 'file';
}

/**
 * Whether a folder may be entered: its real path is inside the workspace, and it hasn't been
 * entered already. One that leads out is counted.
 */
async function mayEnter(state: WalkState, path: string): Promise<boolean> {
	const real = await realpath(path).catch(() => null);
	if (real === null) return false;
	const rel = relative(state.realRoot, real);
	if (rel.startsWith('..') || isAbsolute(rel)) {
		state.result.withheld += 1;
		return false;
	}
	if (state.seen.has(real)) return false;
	state.seen.add(real);
	return true;
}

/** A matching file is kept only when every link on its way stays in the workspace. */
function keepMatch(state: WalkState, rel: string[]): void {
	const inside = resolveWorkspacePath(join(state.plan.searchRel, ...rel), state.plan.workspace);
	if ('error' in inside) state.result.withheld += 1;
	else state.result.matches.push(join(...rel));
}

async function visitEntry(
	state: WalkState,
	folder: Folder,
	entry: Dirent,
	pending: Folder[],
): Promise<void> {
	if (!state.showDots && entry.name.startsWith('.')) return;
	const rel = [...folder.rel, entry.name];
	const path = join(folder.path, entry.name);
	const kind = await entryKind(entry, path);
	if (kind === 'file' && state.glob.match(rel.join('/'))) keepMatch(state, rel);
	if (kind === 'dir') await queueFolder(state, { depth: folder.depth + 1, path, rel }, pending);
}

/** A folder is queued while a match could still lie below it, and only once it may be entered. */
async function queueFolder(state: WalkState, next: Folder, pending: Folder[]): Promise<void> {
	if (next.depth < state.maxDepth && (await mayEnter(state, next.path))) pending.push(next);
}

/** The walk's state, and the stop that ends it. */
function walkState(plan: GlobWalkPlan, maxDepth: number, stopped: Promise<unknown>): WalkState {
	const state: WalkState = {
		glob: new Glob(plan.pattern),
		maxDepth,
		plan,
		realRoot: resolveRealRoot(plan.workspace),
		result: { matches: [], stopped: false, withheld: 0 },
		seen: new Set(),
		showDots: /(^|[\\/{,])\.[^.\\/]/.test(plan.pattern),
		stopping: false,
	};
	void stopped.then(() => {
		state.stopping = true;
	});
	return state;
}

/**
 * Walks the plan's folder for files that match its pattern, until the cap, the end of the tree or
 * the stop. Once `stopped` settles no further folder is read.
 * @param plan - What to match, where, and how many.
 * @param stopped - Settles when the walk must stop.
 * @param read - Reads one folder; tests count calls through it.
 * @returns The matches, whether a stop ended the walk, and what was left out.
 */
export async function walkGlob(
	plan: GlobWalkPlan,
	stopped: Promise<unknown>,
	read: ReadDirectory = readDirectory,
): Promise<GlobWalk> {
	const { maxDepth, prefix } = globShape(plan.pattern);
	const state = walkState(plan, maxDepth, stopped);
	const pending: Folder[] = [];
	await queueFolder(state, { depth: 0, path: join(plan.dir, ...prefix), rel: prefix }, pending);
	while (pending.length > 0 && state.result.matches.length < plan.cap) {
		const folder = pending.pop() as Folder;
		const entries = await readFolder(state, folder.path, read, stopped);
		if (entries === null) return { ...state.result, stopped: true };
		for (const entry of entries) {
			if (state.result.matches.length >= plan.cap) break;
			await visitEntry(state, folder, entry, pending);
		}
	}
	return state.result;
}
