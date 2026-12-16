import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { credentialStoreAt, credentialStoreRefusal } from '../../lib/credential-paths.ts';
import { resolveRealRoot, resolveWorkspacePath } from './constants.ts';

/**
 * Under a root wider than the working directory, another repository's `.git` folder is not the
 * run's to write: #65722 was a scheduled run committing in aidd's checkout
 * (remediation-20261216-native-no-project-run-reaches-fleet). Its own repository stays its own.
 */
function otherGitFolderRefusal(path: string, cwd: string, root?: string): null | string {
	if (root === undefined || resolve(root) === resolve(cwd)) return null;
	const realCwd = resolveRealRoot(cwd);
	for (const candidate of new Set([nearestRealPath(path), path])) {
		if (isBelow(realCwd, candidate)) continue;
		if (candidate.toLowerCase().split(/[\\/]/).includes('.git')) {
			return `ERROR: ${path} is inside another repository's .git folder; a scheduled run may write only its own repository's`;
		}
	}
	return null;
}

/** Strictly inside `folder`. A path on another drive reads as absolute, so it is not. */
function isBelow(folder: string, path: string): boolean {
	const rel = relative(folder, path);
	return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/** The path with its nearest existing ancestor's links resolved. */
function nearestRealPath(path: string): string {
	let existing = path;
	while (!existsSync(existing) && dirname(existing) !== existing) existing = dirname(existing);
	try {
		return join(realpathSync(existing), relative(existing, path)).replace(/[\\/]$/, '') || sep;
	} catch {
		return path;
	}
}

/** Where write_file and edit_file may write: inside the boundary, and not another repository's .git. */
function writableTarget(
	path: unknown,
	cwd: string,
	root?: string,
): { error: string } | { path: string } {
	const resolved = resolveWorkspacePath(path, cwd, root);
	if ('error' in resolved) return resolved;
	const refusal = otherGitFolderRefusal(resolved.path, cwd, root);
	return refusal === null ? resolved : { error: refusal };
}

/** A refusal when the path is a credential store, so its content never reaches the model. */
function storeRefusal(path: string): null | string {
	const label = credentialStoreAt(path);
	return label === undefined ? null : credentialStoreRefusal(path, label);
}

export function readWorkspaceFile(
	args: Record<string, unknown>,
	cwd: string,
	root?: string,
): string {
	const resolved = resolveWorkspacePath(args.path, cwd, root);
	if ('error' in resolved) return resolved.error;
	const refusal = storeRefusal(resolved.path);
	if (refusal !== null) return refusal;
	if (!existsSync(resolved.path)) return `ERROR: File not found: ${resolved.path}`;
	try {
		const stats = statSync(resolved.path);
		if (stats.isDirectory()) {
			return `ERROR: Path is a directory, not a file: ${resolved.path} (use list_directory instead)`;
		}
	} catch (error) {
		return `ERROR: Could not stat path: ${resolved.path} (${error instanceof Error ? error.message : String(error)})`;
	}
	let content: string;
	try {
		content = readFileSync(resolved.path, 'utf8');
	} catch (error) {
		return `ERROR: Could not read file: ${resolved.path} (${error instanceof Error ? error.message : String(error)})`;
	}
	const lines = content.split('\n');
	const offset = typeof args.offset === 'number' ? args.offset : 0;
	const limit = typeof args.limit === 'number' ? args.limit : Math.min(lines.length, 2000);
	return lines
		.slice(offset, offset + limit)
		.map((line, index) => `${String(offset + index + 1).padStart(6)}| ${line}`)
		.join('\n');
}

export function writeWorkspaceFile(
	args: Record<string, unknown>,
	cwd: string,
	root?: string,
): string {
	const resolved = writableTarget(args.path, cwd, root);
	if ('error' in resolved) return resolved.error;
	if (typeof args.content !== 'string') return 'ERROR: content must be a string';
	mkdirSync(dirname(resolved.path), { recursive: true });
	writeFileSync(resolved.path, args.content, 'utf8');
	return `File written successfully: ${resolved.path}`;
}

export function editWorkspaceFile(
	args: Record<string, unknown>,
	cwd: string,
	root?: string,
): string {
	const resolved = writableTarget(args.path, cwd, root);
	if ('error' in resolved) return resolved.error;
	const refusal = storeRefusal(resolved.path);
	if (refusal !== null) return refusal;
	if (!existsSync(resolved.path)) return `ERROR: File not found: ${resolved.path}`;
	if (typeof args.old_string !== 'string' || typeof args.new_string !== 'string') {
		return 'ERROR: old_string and new_string must be strings';
	}
	const content = readFileSync(resolved.path, 'utf8');
	const index = content.indexOf(args.old_string);
	if (index === -1) return 'ERROR: old_string not found in file';
	writeFileSync(
		resolved.path,
		content.slice(0, index) + args.new_string + content.slice(index + args.old_string.length),
		'utf8',
	);
	return `File edited successfully: ${resolved.path}`;
}

export function listWorkspaceDirectory(
	args: Record<string, unknown>,
	cwd: string,
	root?: string,
): string {
	const resolved = resolveWorkspacePath(args.path, cwd, root);
	if ('error' in resolved) return resolved.error;
	if (!existsSync(resolved.path)) return `ERROR: Directory not found: ${resolved.path}`;
	const entries = readdirSync(resolved.path);
	if (entries.length === 0) return '(empty directory)';
	return entries
		.map((entry) => {
			const path = join(resolved.path, entry);
			return statSync(path).isDirectory() ? `${entry}/` : entry;
		})
		.join('\n');
}
