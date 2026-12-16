/**
 * The glob tool's own walk: one filesystem call at a time, so a stop ends the work, not only the
 * wait for it.
 *
 * Bun.Glob's scan runs natively, and a stopped caller can only stop waiting: the walk goes on in
 * the background, and even a worker running it took seconds to close once terminated (Roger,
 * mail 08036b4b, b6fa29b8 review). So the walk is done here, and every call it makes (a folder's
 * listing, a link's target, a folder's real path) is raced against the stop and never started
 * once the stop has settled; the entry loop checks it between entries (Roger, mail 593f4c50).
 * Bun.Glob still decides what matches (Glob.match), but match ignores the dot rule scan
 * applied, so dot entries are skipped here unless the pattern names one.
 *
 * Containment does not trust an entry's type: on Windows a junction's entry reads as a plain
 * folder. Every folder, the start folder included, is entered only when its real path is inside
 * the workspace's real root, each real folder once, so a link loop ends. One that leads out is
 * counted and never read. Each match also passes resolveWorkspacePath, which catches a file link
 * that leads out. A folder that can't be listed is counted too, so an incomplete answer says so.
 */
import type { Dirent, Stats } from 'node:fs';

import { Glob } from 'bun';
import { readdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';

import { resolveRealRoot, resolveWorkspacePath } from './constants.ts';
import { dotFolderParts, type DotFolders, globShape, normalisedPattern } from './glob-pattern.ts';

/** The filesystem calls the walk makes, each bounded by the stop; tests count them. */
export interface WalkIo {
	read: (dir: string) => Promise<Dirent[]>;
	realpath: (path: string) => Promise<string>;
	stat: (path: string) => Promise<Stats>;
}

export interface GlobWalkPlan {
	cap: number;
	/** The resolved folder the pattern is relative to. */
	dir: string;
	pattern: string;
	/** The boundary, when it is wider than the workspace (a no-project scheduled run). */
	root?: string;
	/** That folder as the caller spelled it, relative to the workspace. */
	searchRel: string;
	workspace: string;
}

export interface GlobWalk {
	matches: string[];
	/** Whether a stop ended the walk before it finished. */
	stopped: boolean;
	/** Folders that could not be listed, so their matches are unknown, not absent. */
	unreadable: number;
	/** Links that lead outside the workspace, left out unread. */
	withheld: number;
}

interface Folder {
	depth: number;
	path: string;
	rel: string[];
}

interface WalkState {
	/** The dot folders the pattern names (dotFolderParts). */
	dotFolders: DotFolders;
	/** The pattern's parts that start with a dot: the only names a dot file may match. */
	dotParts: Glob[];
	glob: Glob;
	io: WalkIo;
	/** The pattern's own leading `./`, which scan kept on every match it returned. */
	lead: string;
	maxDepth: number;
	plan: GlobWalkPlan;
	realRoot: string;
	result: GlobWalk;
	seen: Set<string>;
	stopped: Promise<unknown>;
	/** Set once the stop settles; no call starts after it. */
	stopping: boolean;
}

const nodeIo: WalkIo = {
	read: (dir) => readdir(dir, { withFileTypes: true }),
	realpath: (path) => realpath(path),
	stat: (path) => stat(path),
};

/**
 * One filesystem call under the stop: not started once the stop has settled, and not waited for
 * once it settles while the call is in flight.
 * @param state - The walk.
 * @param call - Starts the call.
 * @returns Its result, or 'stop'.
 */
async function bounded<T>(state: WalkState, call: () => Promise<T>): Promise<'stop' | T> {
	const result = state.stopping
		? 'stop'
		: await Promise.race([call(), state.stopped.then(() => 'stop' as const)]);
	if (result !== 'stop' && !state.stopping) return result;
	state.result.stopped = true;
	return 'stop';
}

/**
 * A path that doesn't exist holds nothing. Any other failure, of a listing, a link's target or a
 * real path, is counted, so an incomplete answer says so (Roger 5Q-2).
 */
function counted<T>(state: WalkState, empty: T): (error: unknown) => T {
	return (error) => {
		const code = (error as NodeJS.ErrnoException | null)?.code;
		if (code !== 'ENOENT' && code !== 'ENOTDIR') state.result.unreadable += 1;
		return empty;
	};
}

async function readFolder(state: WalkState, path: string): Promise<'stop' | Dirent[]> {
	return await bounded(state, () => state.io.read(path).catch(counted<Dirent[]>(state, [])));
}

/** A folder or file, following a link to see which; null for anything else, 'stop' on a stop. */
async function entryKind(
	state: WalkState,
	entry: Dirent,
	path: string,
): Promise<'dir' | 'file' | 'stop' | null> {
	if (entry.isDirectory()) return 'dir';
	if (entry.isFile()) return 'file';
	if (!entry.isSymbolicLink()) return null;
	const target = await bounded(state, () => state.io.stat(path).catch(counted(state, null)));
	if (target === 'stop' || target === null) return target;
	return target.isDirectory() ? 'dir' : 'file';
}

/**
 * Whether a folder may be entered: its real path is inside the workspace, and it hasn't been
 * entered already. One that leads out is counted.
 */
async function mayEnter(state: WalkState, path: string): Promise<boolean> {
	const real = await bounded(state, () => state.io.realpath(path).catch(counted(state, null)));
	if (real === 'stop' || real === null) return false;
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
	const inside = resolveWorkspacePath(
		join(state.plan.searchRel, ...rel),
		state.plan.workspace,
		state.plan.root,
	);
	if ('error' in inside) state.result.withheld += 1;
	else state.result.matches.push(`${state.lead}${join(...rel)}`);
}

/** A folder is queued while a match could still lie below it, and only once it may be entered. */
async function queueFolder(state: WalkState, next: Folder, pending: Folder[]): Promise<void> {
	if (next.depth < state.maxDepth && (await mayEnter(state, next.path))) pending.push(next);
}

async function visitEntry(
	state: WalkState,
	folder: Folder,
	entry: Dirent,
	pending: Folder[],
): Promise<void> {
	const rel = [...folder.rel, entry.name];
	const path = join(folder.path, entry.name);
	const kind = await entryKind(state, entry, path);
	if (entry.name.startsWith('.') && !dotAllowed(state, rel, kind)) return;
	if (kind === 'file' && state.glob.match(rel.join('/'))) keepMatch(state, rel);
	if (kind === 'dir') await queueFolder(state, { depth: folder.depth + 1, path, rel }, pending);
}

/**
 * scan's dot rule (dot: false), as measured against Bun 1.4.3: a dot file matches only through a
 * pattern part that starts with a dot, and a dot folder only where the pattern names one
 * (dotFolderParts), so naming `.env` doesn't open `.git`.
 */
function dotAllowed(
	state: WalkState,
	rel: string[],
	kind: 'dir' | 'file' | 'stop' | null,
): boolean {
	const name = rel[rel.length - 1] ?? '';
	if (kind === 'file') return state.dotParts.some((part) => part.match(name));
	return kind === 'dir' && dotFolderNamed(state, rel.length - 1, name);
}

/** Whether the pattern names this dot folder: at its own depth, or at any depth after `**`. */
function dotFolderNamed(state: WalkState, depth: number, name: string): boolean {
	if (state.dotFolders.fixed[depth]?.match(name) === true) return true;
	return state.dotFolders.anyDepth.some((part) => part.match(name));
}

/** The walk's state, and the stop that ends it. */
function walkState(
	plan: GlobWalkPlan,
	maxDepth: number,
	stopped: Promise<unknown>,
	io: WalkIo,
): WalkState {
	const pattern = normalisedPattern(plan.pattern);
	const state: WalkState = {
		dotFolders: dotFolderParts(pattern.split('/')),
		dotParts: pattern
			.split('/')
			.filter((part) => part.startsWith('.'))
			.map((part) => new Glob(part)),
		glob: new Glob(pattern),
		io,
		lead: /^\.[\\/]/.exec(plan.pattern)?.[0] ?? '',
		maxDepth,
		plan,
		realRoot: resolveRealRoot(plan.root ?? plan.workspace),
		result: { matches: [], stopped: false, unreadable: 0, withheld: 0 },
		seen: new Set(),
		stopped,
		stopping: false,
	};
	void stopped.then(() => {
		state.stopping = true;
	});
	return state;
}

/** Visits one folder's entries until the cap or the stop. */
async function visitFolder(state: WalkState, folder: Folder, pending: Folder[]): Promise<void> {
	const entries = await readFolder(state, folder.path);
	if (entries === 'stop') return;
	for (const entry of entries) {
		if (state.result.matches.length >= state.plan.cap) return;
		if (state.stopping) {
			state.result.stopped = true;
			return;
		}
		await visitEntry(state, folder, entry, pending);
	}
}

/**
 * Walks the plan's folder for files that match its pattern, until the cap, the end of the tree or
 * the stop. Once `stopped` settles no further filesystem call starts.
 * @param plan - What to match, where, and how many.
 * @param stopped - Settles when the walk must stop.
 * @param io - The filesystem calls; tests count and stop them.
 * @returns The matches, whether a stop ended the walk, and what was left out or unreadable.
 */
export async function walkGlob(
	plan: GlobWalkPlan,
	stopped: Promise<unknown>,
	io: Partial<WalkIo> = {},
): Promise<GlobWalk> {
	const { maxDepth, prefix } = globShape(plan.pattern);
	const state = walkState(plan, maxDepth, stopped, { ...nodeIo, ...io });
	const pending: Folder[] = [];
	await queueFolder(state, { depth: 0, path: join(plan.dir, ...prefix), rel: prefix }, pending);
	while (!state.stopping && unfinished(state, pending)) {
		await visitFolder(state, pending.pop() as Folder, pending);
	}
	// A stop counts when it cut work short: a call it overtook (bounded), an entry loop it broke,
	// or folders still waiting here. A walk that ran out of tree or reached the cap is complete.
	if (state.stopping && unfinished(state, pending)) state.result.stopped = true;
	return state.result;
}

/** Whether folders are still waiting and the cap has room for more matches. */
function unfinished(state: WalkState, pending: Folder[]): boolean {
	return pending.length > 0 && state.result.matches.length < state.plan.cap;
}
