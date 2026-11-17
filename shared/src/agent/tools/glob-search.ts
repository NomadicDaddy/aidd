/**
 * The agent's glob tool, held to the workspace and to a finite run.
 *
 * Bun.Glob takes its pattern as written: `../outside/*`, an absolute pattern, or `link/*` through
 * a junction that leads out all returned names outside the workspace, even with a contained
 * `cwd` (audit-agent-tool-sandbox-1792504387-glob-patterns-can-enumerate-outside-the-workspace).
 * So a pattern that could reach outside is refused before any scan, and every match is checked
 * against the workspace by the same rule as every other path the tools take
 * (resolveWorkspacePath: lexical, then the real path of each link on the way). A match outside is
 * withheld and counted, never named.
 *
 * The scan runs under the search bound (search-bounds.ts). Bun's scan yields only matches, so a
 * large tree with few of them is raced against the bound rather than checked between matches.
 * On a stop the walk is let go without waiting for it: waiting would wait for its next match.
 */
import { Glob } from 'bun';
import { isAbsolute, join } from 'node:path';

import { resolveWorkspacePath } from './constants.ts';
import { SEARCH_DEADLINE_MS, searchStop, type SearchStop } from './search-bounds.ts';

const RESULT_CAP = 500;

interface GlobTarget {
	dir: string;
	pattern: string;
	/** The search folder as the caller spelled it, relative to the workspace. */
	searchRel: string;
}

interface GlobScan {
	matches: string[];
	stopped?: SearchStop;
	withheld: number;
}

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

function globTarget(args: Record<string, unknown>, cwd: string): { error: string } | GlobTarget {
	if (typeof args.pattern !== 'string' || args.pattern.trim() === '') {
		return { error: 'ERROR: pattern must be a non-empty string' };
	}
	const refusal = globPatternRefusal(args.pattern);
	if (refusal !== null) return { error: refusal };
	const searchRel = args.path ?? '.';
	const resolved = resolveWorkspacePath(searchRel, cwd);
	if ('error' in resolved) return resolved;
	return { dir: resolved.path, pattern: args.pattern, searchRel: String(searchRel) };
}

/** Whether a match, relative to the search folder, is inside the workspace by every link. */
function inWorkspace(target: GlobTarget, file: string, cwd: string): boolean {
	return !('error' in resolveWorkspacePath(join(target.searchRel, file), cwd));
}

async function scanWithin(
	target: GlobTarget,
	cwd: string,
	stopped: Promise<SearchStop>,
): Promise<GlobScan> {
	const scan: GlobScan = { matches: [], withheld: 0 };
	const walk = new Glob(target.pattern).scan({ cwd: target.dir, dot: false });
	const files = walk[Symbol.asyncIterator]();
	while (scan.matches.length < RESULT_CAP) {
		const next = await Promise.race([files.next(), stopped]);
		if (typeof next === 'string') {
			scan.stopped = next;
			void files.return?.(undefined).catch(() => {});
			return scan;
		}
		if (next.done === true) return scan;
		if (inWorkspace(target, next.value, cwd)) scan.matches.push(next.value);
		else scan.withheld += 1;
	}
	await files.return?.(undefined);
	return scan;
}

function withheldNote(scan: GlobScan): string {
	return scan.withheld === 0
		? ''
		: `\n(${String(scan.withheld)} match(es) outside the workspace were withheld)`;
}

function globResult(scan: GlobScan, deadlineMs: number): string {
	if (scan.stopped === 'aborted') return 'ERROR: glob aborted';
	const found = scan.matches.join('\n');
	if (scan.stopped === 'timeout') {
		return `ERROR: glob timed out after ${String(deadlineMs)}ms; ${String(scan.matches.length)} file(s) found before it stopped${found ? `:\n${found}` : ''}${withheldNote(scan)}`;
	}
	if (scan.matches.length === 0) return `No files found matching pattern.${withheldNote(scan)}`;
	const capped = scan.matches.length >= RESULT_CAP ? '\n... (results capped at 500 files)' : '';
	return `${found}${capped}${withheldNote(scan)}`;
}

/**
 * The glob tool: files under the workspace that match a pattern, at most 500.
 * @param args - The tool arguments: `pattern`, and optionally `path`, the folder to search.
 * @param cwd - The workspace root.
 * @param signal - The caller's cancellation, when there is one.
 * @param deadlineMs - The search's deadline; tests shorten it.
 * @returns The matching files, a refusal, or the stop that ended the search.
 */
export async function globWorkspace(
	args: Record<string, unknown>,
	cwd: string,
	signal?: AbortSignal,
	deadlineMs = SEARCH_DEADLINE_MS,
): Promise<string> {
	const target = globTarget(args, cwd);
	if ('error' in target) return target.error;
	if (signal?.aborted) return 'ERROR: glob aborted before it started';
	const stop = searchStop(signal, deadlineMs);
	try {
		return globResult(await scanWithin(target, cwd, stop.stopped), deadlineMs);
	} catch (error) {
		return `ERROR: Glob failed: ${error instanceof Error ? error.message : String(error)}`;
	} finally {
		stop.release();
	}
}
