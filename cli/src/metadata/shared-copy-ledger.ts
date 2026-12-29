import { entryAt, physical } from 'aidd-shared/git/owned-git-file';
import {
	type CopyLedger,
	parseLedger,
	sha256Of,
	SHARED_COPY_LIST,
} from 'aidd-shared/git/shared-copy-list';
import { metadataPath } from 'aidd-shared/metadata/paths';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { RepoLayout } from './staged-reference-git.ts';

import { checkOwnInfoFile, excludeLockFile, replaceFile } from './staged-reference-exclude.ts';
import { repoLayout } from './staged-reference-git.ts';

// What aidd knows about the shared files it copied into a project: for each copy the checkout, the
// path and the hash of what aidd wrote, and which lines of the managed exclude block are there for
// such copies. It is one file beside info/exclude, so every worktree of the repository shares it as
// they share the block. A project that isn't in a repository keeps it in .aidd/, and the first run
// after its `git init` takes it over.

const NO_REPOSITORY_LEDGER = 'shared-copies.json';

const EMPTY_LEDGER = ledgerText({ copies: [], lines: [] });

/** The place a project's copies go to, and where aidd keeps what it knows about them. */
export interface CopyGround {
	/** The checkout's physical root, which names it in the ledger. */
	checkout: string;
	layout: RepoLayout | undefined;
	ledgerFile: string;
	lockFile: string;
	/** The project's path below the checkout root, with a trailing slash, or ''. */
	prefix: string;
	projectDir: string;
}

export type Standing = { at: string; kind: 'theirs' } | { kind: 'absent' } | { kind: 'own' };

/** @throws {Error} When the project lies in a repository git can't read. */
export async function copyGround(projectDir: string): Promise<CopyGround> {
	const layout = await repoLayout(projectDir);
	const checkout = physical(layout?.root ?? projectDir);
	if (checkout === null) throw new Error(`${projectDir} cannot be resolved`);
	if (layout === undefined) {
		if (insideRepository(checkout)) {
			throw new Error(`git could not read the repository that holds ${projectDir}`);
		}
		const ledgerFile = metadataPath(projectDir, NO_REPOSITORY_LEDGER);
		const lockFile = `${ledgerFile}.lock`;
		return { checkout, layout, ledgerFile, lockFile, prefix: '', projectDir };
	}
	const ledgerFile = join(dirname(layout.excludeFile), SHARED_COPY_LIST);
	const lockFile = excludeLockFile(layout);
	return { checkout, layout, ledgerFile, lockFile, prefix: layout.prefix, projectDir };
}

function insideRepository(directory: string): boolean {
	if (existsSync(join(directory, '.git'))) return true;
	const parent = dirname(directory);
	return parent !== directory && insideRepository(parent);
}

/**
 * The ledger, with what the project's .aidd/ held from before it had a repository, and without the
 * copies in checkouts that are gone: they would keep a line that hides nothing of aidd's any more.
 */
export async function readLedger(ground: CopyGround): Promise<CopyLedger> {
	if (ground.layout !== undefined) await checkOwnInfoFile(ground.layout, ground.ledgerFile);
	const ledger = await parseLedger(ground.ledgerFile);
	if (ground.layout === undefined) return ledger;
	ledger.copies = ledger.copies.filter(({ checkout }) => entryAt(checkout) !== 'absent');
	const earlier = await parseLedger(metadataPath(ground.projectDir, NO_REPOSITORY_LEDGER));
	for (const { path, sha256 } of earlier.copies) {
		const repoPath = `${ground.prefix}${path}`;
		if (hashesAt(ledger, ground.checkout, repoPath).length > 0) continue;
		ledger.copies.push({ checkout: ground.checkout, path: repoPath, sha256 });
	}
	return ledger;
}

/** Writes the ledger when it changed, then drops the one from before the repository. */
export async function writeLedger(ground: CopyGround, ledger: CopyLedger): Promise<void> {
	const copies = [...ledger.copies].sort((a, b) =>
		`${a.path}\0${a.checkout}`.localeCompare(`${b.path}\0${b.checkout}`),
	);
	const text = ledgerText({ copies, lines: [...ledger.lines].sort() });
	const current = existsSync(ground.ledgerFile)
		? await readFile(ground.ledgerFile, 'utf8')
		: EMPTY_LEDGER;
	if (text !== current) await replaceFile(ground.ledgerFile, text);
	const earlier = metadataPath(ground.projectDir, NO_REPOSITORY_LEDGER);
	if (ground.layout !== undefined && existsSync(earlier)) await unlink(earlier);
}

function ledgerText(ledger: CopyLedger): string {
	return `${JSON.stringify(ledger, null, '\t')}\n`;
}

export function hashesAt(ledger: CopyLedger, checkout: string, path: string): string[] {
	const entry = ledger.copies.find((copy) => copy.checkout === checkout && copy.path === path);
	return entry?.sha256 ?? [];
}

/** Records what aidd wrote at a path of a checkout; no hashes drops the entry. */
export function setHashes(
	ledger: CopyLedger,
	checkout: string,
	path: string,
	sha256: string[],
): void {
	ledger.copies = ledger.copies.filter(
		(copy) => copy.checkout !== checkout || copy.path !== path,
	);
	if (sha256.length > 0) ledger.copies.push({ checkout, path, sha256 });
}

/**
 * What stands at a path of a checkout: nothing, aidd's own unchanged copy, or something of a
 * person's, with the path where it stands. A link on the way, or a file where a folder is needed,
 * is a person's too.
 */
export function standingAt(checkout: string, path: string, hashes: string[]): Standing {
	const parts = path.split('/');
	for (let count = 1; count < parts.length; count += 1) {
		const at = parts.slice(0, count).join('/');
		const entry = entryAt(join(checkout, at));
		if (entry === 'absent') return { kind: 'absent' };
		if (entry === 'unknown' || !entry.isDirectory()) return { at, kind: 'theirs' };
	}
	if (entryAt(join(checkout, path)) === 'absent') return { kind: 'absent' };
	return holdsOneOf(join(checkout, path), hashes)
		? { kind: 'own' }
		: { at: path, kind: 'theirs' };
}

function holdsOneOf(file: string, hashes: string[]): boolean {
	const entry = entryAt(file);
	if (typeof entry === 'string' || !entry.isFile() || hashes.length === 0) return false;
	return hashes.includes(sha256Of(readFileSync(file)));
}
