import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { boundedGitProbe } from '../run-provenance-resolve.ts';
import { isInMetadataFolder, pathsHiddenByBlock } from './exclude-block.ts';
import { physical } from './owned-git-file.ts';

// aidd's list of the shared files it copied into a repository's checkouts, kept beside info/exclude
// (cli/src/metadata/shared-copy-ledger.ts writes it), and what its lines hide in a run's worktree.
// A run's worktree gets no copies, but it shares the one exclude file, so a file the run itself
// writes at such a path shows in no `git status`. Every step that deletes a run's worktree asks here
// first, or that file would go without a word.

export const SHARED_COPY_LIST = 'aidd-shared-copies.json';

interface CopyEntry {
	/** The physical root of the checkout that holds the copy. */
	checkout: string;
	/** Path below that root, with `/`. */
	path: string;
	/** Hashes of what aidd wrote; two only while a newer version is being written. */
	sha256: string[];
}

export interface CopyLedger {
	copies: CopyEntry[];
	/** Paths whose line in the managed block was added for a shared copy. */
	lines: string[];
}

/**
 * Reads a list of shared copies; one that doesn't exist is empty.
 * @param file - The list's path.
 * @returns The list.
 * @throws {Error} When the file is there but isn't such a list.
 */
export async function parseLedger(file: string): Promise<CopyLedger> {
	if (!existsSync(file)) return { copies: [], lines: [] };
	try {
		const value: unknown = JSON.parse(await readFile(file, 'utf8'));
		if (isLedger(value)) return value;
	} catch (err) {
		throw new Error(`${file} cannot be read as aidd's list of shared copies`, { cause: err });
	}
	throw new Error(`${file} is not aidd's list of shared copies`);
}

function isStrings(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isLedger(value: unknown): value is CopyLedger {
	if (typeof value !== 'object' || value === null) return false;
	if (!('copies' in value) || !('lines' in value) || !isStrings(value.lines)) return false;
	return Array.isArray(value.copies) && value.copies.every(isCopyEntry);
}

function isCopyEntry(value: unknown): value is CopyEntry {
	if (typeof value !== 'object' || value === null) return false;
	const { checkout, path, sha256 } = value as Record<string, unknown>;
	return isStrings([checkout, path]) && isStrings(sha256);
}

/**
 * The hash a copy is known by.
 * @param bytes - The file's content.
 * @returns Its SHA-256, in hex.
 */
export function sha256Of(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

async function gitText(dir: string, args: string[], timeoutMs: number): Promise<string> {
	const read = await boundedGitProbe(args, dir, timeoutMs);
	if (read.exitCode !== 0) throw new Error(`git ${args[0]} failed in ${dir}`);
	return read.stdout;
}

/**
 * The untracked files in a run's worktree that only a line of aidd's block hides from git. What the
 * project's own .gitignore ignores is left out, as are `.aidd`, which the run's write-back owns, and
 * an unchanged copy aidd made in this very checkout.
 * @param dir - The worktree's root.
 * @param timeoutMs - The deadline for each git command.
 * @returns Their paths below the root, with `/`.
 * @throws {Error} When git, the exclude file or the list can't be read.
 */
export async function hiddenRunFiles(dir: string, timeoutMs: number): Promise<string[]> {
	const where = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
	const commonDir = (await gitText(dir, where, timeoutMs)).replace(/\r?\n$/u, '');
	const info = join(commonDir, 'info');
	const { copies, lines: listed } = await parseLedger(join(info, SHARED_COPY_LIST));
	// The block is what hides a file, so it is asked, not the list, which may be gone.
	const exclude = join(info, 'exclude');
	const block = existsSync(exclude) ? pathsHiddenByBlock(await readFile(exclude, 'utf8')) : [];
	const lines = block.filter((path) => !isInMetadataFolder(path) || listed.includes(path));
	if (lines.length === 0) return [];
	// Only the project's own rules are read, so what is hidden by info/exclude is listed.
	const list = ['ls-files', '--others', '-z', '--exclude-per-directory=.gitignore'];
	const untracked = (await gitText(dir, list, timeoutMs)).split('\0').filter(Boolean);
	const checkout = physical(dir);
	const isOwnCopy = (path: string): boolean =>
		copies.some(
			(copy) =>
				copy.checkout === checkout &&
				copy.path === path &&
				copy.sha256.includes(sha256Of(readFileSync(join(dir, path)))),
		);
	// Where git ignores case, a line hides every spelling. Elsewhere the other spellings are visible,
	// so naming them too is harmless.
	const hidden = lines.map((line) => line.toLowerCase());
	return untracked.filter((path) => {
		const name = path.toLowerCase();
		const named = hidden.some((line) => name === line || name.startsWith(`${line}/`));
		return named && !name.startsWith('.aidd/') && !isOwnCopy(path);
	});
}
