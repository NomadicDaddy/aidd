import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

export const maxToolResultChars = 100_000;
export const maxCommandOutputChars = 50_000;
// The longest a single tool call may declare. The backend idle monitor extends its silence
// allowance up to this same value, so a call can never outlive the guard that watches it.
export const maxToolTimeoutMs = 1_800_000;
export const excludedSearchDirs = [
	'node_modules',
	'.git',
	'dist',
	'build',
	'.next',
	'.aidd/iterations',
	'data',
	'coverage',
	'.cache',
	'vendor',
];

/**
 * Resolve the workspace root with symlink awareness. The root itself may be a
 * symlink (e.g. a temp dir on CI), so we realpath it once for consistent
 * comparison against resolved paths.
 */
export function resolveRealRoot(cwd: string): string {
	const root = resolve(cwd);
	try {
		return realpathSync(root);
	} catch {
		return root;
	}
}

/**
 * After lexical resolution confirms a path stays within the workspace,
 * verify that no symlink component escapes. Walk existing ancestors with
 * realpathSync; the final path component may not exist yet (write_file to
 * a new file), so only existing ancestors are checked.
 *
 * Exported: the bash workspace policy reuses this so `bash` and the structured filesystem
 * tools enforce one symlink boundary rather than two that drift apart.
 *
 * A dangling link is not skipped: `existsSync` is false for one, so the walk used to pass over it
 * and judge only its parent, while a write through it creates the file wherever it points. Each
 * step is `lstat`ed first, and a dangling link is judged by its own target (and that target's
 * chain, up to MAX_LINK_HOPS links deep).
 */
export function verifyRealPathWithinRoot(
	lexicalPath: string,
	realRoot: string,
	hops = 0,
): null | string {
	// Walk upward from the resolved path, realpathSync-ing each existing
	// ancestor. The leaf (the file itself) may not exist yet.
	let current = lexicalPath;
	while (true) {
		const danglingTarget = danglingLinkTarget(current);
		if (danglingTarget !== null)
			return verifyDanglingLink(current, danglingTarget, realRoot, hops);
		if (existsSync(current)) {
			try {
				const realCurrent = realpathSync(current);
				const rel = relative(realRoot, realCurrent);
				if (rel !== '' && (rel.startsWith('..') || isAbsolute(rel))) {
					return `ERROR: Path escapes working directory via symlink: ${realCurrent}`;
				}
			} catch {
				// If realpathSync fails on an existing path, deny access.
				return `ERROR: Could not resolve real path: ${current}`;
			}
			break;
		}
		const parent = dirname(current);
		if (parent === current) break; // reached filesystem root
		current = parent;
	}
	return null;
}

/** How many dangling links in a chain are followed before the path is refused as unresolvable. */
export const MAX_LINK_HOPS = 8;

/** The absolute target of `path` when it is a symlink or junction whose target does not exist. */
export function danglingLinkTarget(path: string): null | string {
	try {
		if (!lstatSync(path).isSymbolicLink() || existsSync(path)) return null;
		return resolve(dirname(path), readlinkSync(path));
	} catch {
		return null;
	}
}

function verifyDanglingLink(
	link: string,
	target: string,
	realRoot: string,
	hops: number,
): null | string {
	if (hops >= MAX_LINK_HOPS) return `ERROR: Could not resolve real path: ${link}`;
	// The folder the link sits in may itself be a link out of the workspace.
	const parentError = verifyRealPathWithinRoot(dirname(link), realRoot, hops + 1);
	if (parentError !== null) return parentError;
	const rel = relative(realRoot, target);
	if (rel !== '' && (rel.startsWith('..') || isAbsolute(rel))) {
		return `ERROR: Path escapes working directory via symlink: ${target}`;
	}
	// The target is inside lexically; its own existing ancestors may still leave through a link.
	return verifyRealPathWithinRoot(target, realRoot, hops + 1);
}

/**
 * @param cwd Where a relative path starts.
 * @param root The boundary: the working directory itself, except for a no-project scheduled run,
 * which the server gives the applications root and which may then name paths absolutely.
 */
export function resolveWorkspacePath(
	userPath: unknown,
	cwd: string,
	root = cwd,
): { error: string } | { path: string } {
	if (typeof userPath !== 'string' || userPath.trim() === '') {
		return { error: 'ERROR: path must be a non-empty string' };
	}
	const absolute = isAbsolute(userPath) || /^[A-Za-z]:/.test(userPath);
	const wide = resolve(root) !== resolve(cwd);
	if (absolute && !wide) {
		return { error: `ERROR: Absolute paths are not allowed: ${userPath}` };
	}
	const realRoot = resolveRealRoot(root);
	const target = resolve(resolveRealRoot(cwd), userPath);
	// An absolute path is spelled against the root as configured, which may itself be a link.
	const rel = relative(absolute ? resolve(root) : realRoot, target);
	if (rel.startsWith('..') || isAbsolute(rel)) {
		return { error: `ERROR: Path escapes working directory: ${userPath}` };
	}
	// Symlink escape check: verify no symlink in the resolved path chain
	// points outside the workspace root.
	const symlinkError = verifyRealPathWithinRoot(target, realRoot);
	if (symlinkError) return { error: symlinkError };
	return { path: target };
}

export function truncate(result: string, maxChars: number, label: string): string {
	return result.length > maxChars ? `${result.substring(0, maxChars)}\n... (${label})` : result;
}
