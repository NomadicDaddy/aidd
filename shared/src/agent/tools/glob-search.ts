/**
 * The agent's glob tool, held to the workspace and to a finite run.
 *
 * Bun.Glob's scan takes its pattern as written: `../outside/*`, an absolute pattern, or `link/*`
 * through a junction that leads out all returned names outside the workspace, even with a
 * contained `cwd` (native-agent-backend clause 43 and criterion 48). So a pattern that could
 * reach outside is refused before any folder is read, and the walk (glob-walk.ts) follows a link
 * only after resolveWorkspacePath, the rule every other path the tools take is held to, finds it
 * inside. A link that leads out is counted and left unread, never named.
 *
 * The walk runs under the search bound (search-bounds.ts), and once the bound settles it reads
 * no further folder, so a stop ends the work as well as the wait.
 */
import { isAbsolute } from 'node:path';

import { resolveWorkspacePath } from './constants.ts';
import { type GlobWalk, type GlobWalkPlan, walkGlob } from './glob-walk.ts';
import { SEARCH_DEADLINE_MS, searchStop } from './search-bounds.ts';

const RESULT_CAP = 500;

/**
 * A pattern that could name something outside the workspace: absolute, drive-qualified, rooted,
 * or with a `..` component, a brace alternative included (`{..,src}/*`).
 * @param pattern - The glob pattern.
 * @returns The refusal, or null for a pattern that stays below its folder.
 */
export function globPatternRefusal(pattern: string): null | string {
	if (isAbsolute(pattern) || /^[A-Za-z]:/.test(pattern) || /^[\\/]/.test(pattern)) {
		return `ERROR: Absolute glob patterns are not allowed: ${pattern}`;
	}
	if (pattern.split(/[\\/{},]/).includes('..')) {
		return `ERROR: Glob pattern escapes working directory: ${pattern}`;
	}
	return null;
}

function globPlan(
	args: Record<string, unknown>,
	cwd: string,
	root: string | undefined,
): { error: string } | GlobWalkPlan {
	if (typeof args.pattern !== 'string' || args.pattern.trim() === '') {
		return { error: 'ERROR: pattern must be a non-empty string' };
	}
	const refusal = globPatternRefusal(args.pattern);
	if (refusal !== null) return { error: refusal };
	const searchRel = args.path ?? '.';
	const resolved = resolveWorkspacePath(searchRel, cwd, root);
	if ('error' in resolved) return resolved;
	return {
		cap: RESULT_CAP,
		dir: resolved.path,
		pattern: args.pattern,
		...(root === undefined ? {} : { root }),
		searchRel: String(searchRel),
		workspace: cwd,
	};
}

/** What the answer left out: links that lead out, and folders that couldn't be listed. */
function withheldNote(walk: GlobWalk): string {
	const links =
		walk.withheld === 0
			? ''
			: `\n(${String(walk.withheld)} link(s) leading outside the workspace were left out)`;
	const unreadable =
		walk.unreadable === 0
			? ''
			: `\n(${String(walk.unreadable)} folder(s) could not be read, so the list may be incomplete)`;
	return `${links}${unreadable}`;
}

/** A walk the deadline stopped: what it found until then, named as a timeout. */
function timedOut(walk: GlobWalk, deadlineMs: number): string {
	const found = walk.matches.join('\n');
	return `ERROR: glob timed out after ${String(deadlineMs)}ms; ${String(walk.matches.length)} file(s) found before it stopped${found ? `:\n${found}` : ''}${withheldNote(walk)}`;
}

function globResult(walk: GlobWalk, signal: AbortSignal | undefined, deadlineMs: number): string {
	if (walk.stopped) return signal?.aborted ? 'ERROR: glob aborted' : timedOut(walk, deadlineMs);
	const found = walk.matches.join('\n');
	if (walk.matches.length === 0) return `No files found matching pattern.${withheldNote(walk)}`;
	const capped = walk.matches.length >= RESULT_CAP ? '\n... (results capped at 500 files)' : '';
	return `${found}${capped}${withheldNote(walk)}`;
}

/**
 * The glob tool: files under the workspace that match a pattern, at most 500.
 * @param args - The tool arguments: `pattern`, and optionally `path`, the folder to search.
 * @param cwd - The workspace root.
 * @param signal - The caller's cancellation, when there is one.
 * @param deadlineMs - The search's deadline; tests shorten it.
 * @param root - The boundary, when wider than `cwd` (a no-project scheduled run).
 * @returns The matching files, a refusal, or the stop that ended the search.
 */
export async function globWorkspace(
	args: Record<string, unknown>,
	cwd: string,
	signal?: AbortSignal,
	deadlineMs = SEARCH_DEADLINE_MS,
	root?: string,
): Promise<string> {
	const plan = globPlan(args, cwd, root);
	if ('error' in plan) return plan.error;
	if (signal?.aborted) return 'ERROR: glob aborted before it started';
	const stop = searchStop(signal, deadlineMs);
	try {
		return globResult(await walkGlob(plan, stop.stopped), signal, deadlineMs);
	} catch (error) {
		return `ERROR: Glob failed: ${error instanceof Error ? error.message : String(error)}`;
	} finally {
		stop.release();
	}
}
