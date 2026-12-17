import type { WriteGuardSnapshot, WriteViolation } from './write-allowlist/types.ts';

import {
	committedPathsSince,
	gitHead,
	gitStatusEntries,
	worktreeBlobs,
} from './write-allowlist/git.ts';
import { escapingAllowlistLink } from './write-allowlist/links.ts';

// Shared write-allowlist guard: snapshot the worktree before a step/backend runs,
// diff after, and revert anything written outside the allowlisted relative paths.
// Git is the snapshot/diff/revert substrate. Non-git projects cannot be guarded
// this way — captureWriteGuardSnapshot returns null and the caller decides whether
// to proceed unguarded or refuse (callers that require enforcement should refuse).
//
// This module is the canonical implementation shared by the CLI orchestrator's
// --write-allowlist guard and the pipeline's metadata-only backstop.

export { describeWriteGuardRevert } from './write-allowlist/describe.ts';
export { revertWriteViolations } from './write-allowlist/revert.ts';
export type { WriteGuardSnapshot, WriteViolation } from './write-allowlist/types.ts';

export async function captureWriteGuardSnapshot(
	projectDir: string,
): Promise<null | WriteGuardSnapshot> {
	const entries = await gitStatusEntries(projectDir);
	if (entries === null) return null;
	const blobs = await worktreeBlobs(projectDir, entries.keys());
	return { blobs, entries, head: await gitHead(projectDir) };
}

export function normalizeAllowEntry(entry: string): string {
	return entry
		.replace(/\\/g, '/')
		.replace(/^\.?\//, '')
		.replace(/\/+$/, '');
}

/**
 * The first allowlisted path that is, or holds, a link out of the repository (see
 * write-allowlist/links.ts). A write through it lands outside while git reports an allowed path,
 * so a caller refuses to start, and a diff that finds one returns null: the boundary is unverified.
 * @param projectDir The repository root.
 * @param allowlist The allowlist as configured.
 * @returns Null when no allowlisted link leads out, or the offending path.
 */
export function allowlistLinkEscape(projectDir: string, allowlist: string[]): null | string {
	return escapingAllowlistLink(projectDir, allowlist.map(normalizeAllowEntry));
}

export function isPathAllowlisted(path: string, allowlist: string[]): boolean {
	const normalized = path.replace(/\\/g, '/');
	return allowlist.some((entry) => {
		const allow = normalizeAllowEntry(entry);
		return allow.length > 0 && (normalized === allow || normalized.startsWith(`${allow}/`));
	});
}

// Paths whose status changed since the baseline and that fall outside the allowlist.
// Pre-existing dirt belongs to the baseline, not to this iteration.
//
// Also detects destructive operations (git reset --hard, git checkout ., git clean -fdx)
// that take no path argument: these discard baseline-dirty files, making the tree
// CLEANER rather than dirtier. A baseline path that is no longer dirty (and is not
// allowlisted) is flagged as a destructivelyDiscarded violation so the caller can
// block or report the loss of uncommitted operator work.
export async function diffWriteViolations(
	projectDir: string,
	allowlist: string[],
	baseline: WriteGuardSnapshot,
): Promise<null | WriteViolation[]> {
	// A link out of the repository made during the run hides what was written through it.
	if (allowlistLinkEscape(projectDir, allowlist) !== null) return null;
	const current = await gitStatusEntries(projectDir);
	if (current === null) return null;
	const byPath = new Map<string, WriteViolation>();
	for (const [path, status] of current) {
		if (baseline.entries.get(path) === status) continue;
		if (isPathAllowlisted(path, allowlist)) continue;
		byPath.set(path, {
			committed: false,
			destructivelyDiscarded: false,
			path,
			untracked: !baseline.entries.has(path) && status === '??',
		});
	}
	const committed = await committedPathsSince(projectDir, baseline.head);
	if (committed === null) return null;
	for (const path of committed) {
		if (isPathAllowlisted(path, allowlist)) continue;
		// A path can be both committed and still dirty; the committed flag wins because
		// reverting it requires rewinding HEAD, which also clears any residual dirt.
		byPath.set(path, {
			committed: true,
			destructivelyDiscarded: false,
			path,
			untracked: false,
		});
	}
	await addDiscardedViolations(projectDir, byPath, baseline, current, allowlist);
	return [...byPath.values()].sort((left, right) => left.path.localeCompare(right.path));
}

// Destructive detection: a baseline-dirty path that is no longer dirty (not in the
// current status) was discarded by something like `git reset --hard`, `git checkout .`,
// `git restore .`, or `git clean -fdx`. These commands take no path argument so the
// bash workspace policy never fires, and they make the tree CLEANER — so the dirty-path
// diff finds nothing. Flagging these paths as violations lets the caller block
// or report the loss of uncommitted operator work outside the allowlist.
//
// A path clean now holds what HEAD holds, so it lost something only if its baseline content is not
// that. Deciding by content, not by status code, keeps a path the run committed whole (staged-only,
// untracked, or `MM` with the rest staged too) from being reported as discarded: that told the
// operator files staged before the run were "deleted and NOT recoverable" while they sat committed
// on disk (bbs-load-tester's .githooks, 2026-10-21). A path partly committed and then discarded
// still differs, and is still reported.
async function addDiscardedViolations(
	projectDir: string,
	byPath: Map<string, WriteViolation>,
	baseline: WriteGuardSnapshot,
	current: Map<string, string>,
	allowlist: string[],
): Promise<void> {
	const candidates = [...baseline.entries.keys()].filter(
		(path) => !current.has(path) && !isPathAllowlisted(path, allowlist),
	);
	const now = await worktreeBlobs(projectDir, candidates);
	for (const path of candidates) {
		if (sameContent(baseline.blobs.get(path), now.get(path))) continue;
		const status = baseline.entries.get(path) ?? '';
		byPath.set(path, discardedViolation(path, status, byPath.get(path)?.committed === true));
	}
}

// undefined is a path that was not a file (absent), null one that could not be hashed. Absent on
// both sides is unchanged; anything unhashed on either side is not known to be, so it is reported.
function sameContent(before: null | string | undefined, after: null | string | undefined): boolean {
	return before !== null && after !== null && before === after;
}

function discardedViolation(path: string, status: string, committed: boolean): WriteViolation {
	return {
		committed,
		destructivelyDiscarded: true,
		path,
		// Whether any committed version exists is read from the baseline status, which is the
		// only evidence there is: a path untracked (`??`) or newly added (`A`) at baseline had
		// none, so its discard deleted the file outright, unless the run committed it. This was
		// `false` unconditionally, and the loss message then promised a committed version that
		// did not exist.
		untracked: !committed && (status === '??' || status.startsWith('A')),
	};
}

export function formatViolationPaths(violations: WriteViolation[], limit = 8): string {
	const paths = violations.map((violation) => violation.path);
	if (paths.length <= limit) return paths.join(', ');
	return `${paths.slice(0, limit).join(', ')} … and ${paths.length - limit} more`;
}

export function buildWriteAllowlistRetryPrompt(
	prompt: string,
	allowlist: string[],
	violations: WriteViolation[],
): string {
	const lines = violations.slice(0, 25).map((violation) => `- ${violation.path}`);
	if (violations.length > 25) lines.push(`- … and ${violations.length - 25} more`);
	return [
		'## aidd WRITE ALLOWLIST RETRY',
		'',
		'Your previous attempt modified or discarded files outside the allowed paths.',
		'In a worktree of its own they have been reverted; in a shared checkout they are left',
		'as they are. Either way, this run may ONLY create or modify files under:',
		...allowlist.map((entry) => `- ${normalizeAllowEntry(entry)}/`),
		'',
		'Paths that violated the constraint:',
		...lines,
		'',
		'Redo the work writing only inside the allowed paths. Do not use destructive git',
		'commands (git reset --hard, git checkout ., git clean) that discard uncommitted work.',
		'A change you did not make belongs to someone else: never revert, restore or check it',
		'out. Report it in your final summary and carry on.',
		'If an output has no legitimate home in the allowed paths, describe it in your',
		'final summary instead of writing it.',
		'',
		'---',
		'',
		prompt,
	].join('\n');
}

// Detects whether the given directory is a git repository by attempting a porcelain
// status call. Returns null (not a git repo) or true. Used by callers that need to
// decide whether write-allowlist enforcement is available before proceeding.
export async function isGitRepository(projectDir: string): Promise<boolean> {
	const entries = await gitStatusEntries(projectDir);
	return entries !== null;
}
