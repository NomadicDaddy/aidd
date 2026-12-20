import type { Stats } from 'node:fs';

import { copyFile, link, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { entryAt } from '../../git/owned-git-file.ts';
import { renameWithRetry } from '../../lib/atomicWrite.ts';

// What the installer may write at each name in a project's hooks folder. `copyFile` writes through
// whatever is at its destination, so a link at a guard's name, a guard file with a second hard link,
// or a hooks folder reached through a link or junction would put the copy somewhere outside the
// project's own hooks folder. Every entry is inspected first, no link followed, and only one that
// would actually be written is refused. These are checks made before the write: the write itself
// creates by hard link or replaces by rename, so it never writes through an entry either.

/** create: nothing is at the name; replace: an ordinary file to overwrite; leave: kept as it is. */
type EntryWrite = 'leave' | PlacedWrite;

/** How a file that is written is put in place. */
type PlacedWrite = 'create' | 'replace';

/** A guard to deliver and how its name is written. */
export interface GuardWrite {
	guard: string;
	write: PlacedWrite;
}

/**
 * Whether the hooks folder lies inside the project: each component of `hooksRel` that exists is a
 * real directory, not a link or a junction (lstat reports both as links), and none can't be
 * inspected. A missing tail is fine: mkdir creates it below a component already found real. Folders
 * above the project root are the project's own location and are not looked at. Every caller passes
 * the constant HOOKS_DIR, so the walk never meets `..` or an absolute path; a caller with a
 * computed path would need those checked first.
 */
export function hooksFolderInside(projectDir: string, hooksRel: string): boolean {
	let path = projectDir;
	for (const part of hooksRel.split(/[\\/]/).filter(Boolean)) {
		path = join(path, part);
		const entry = entryAt(path);
		if (entry === 'absent') return true;
		if (entry === 'unknown' || entry.isSymbolicLink() || !entry.isDirectory()) return false;
	}
	return true;
}

/**
 * The guards to write, decided for every guard before the first write, or undefined when any of
 * them must be refused, so a refused install writes no guard at all.
 */
export async function planGuards(
	source: string,
	hooksDir: string,
	guards: string[],
	keep: boolean,
): Promise<GuardWrite[] | undefined> {
	const plan: GuardWrite[] = [];
	for (const guard of guards) {
		// A guard the source does not ship is not an error: only guards the wrapper actually
		// sources are present, and copying a missing one would fail the whole install.
		if (!(await Bun.file(join(source, guard)).exists())) continue;
		const write = await guardWrite(join(hooksDir, guard), keep);
		if (write === undefined) return undefined;
		if (write !== 'leave') plan.push({ guard, write });
	}
	return plan;
}

/**
 * How one guard's name is written, or undefined to refuse it. Beside a kept hook a guard already
 * present is left as it is, whatever it is, since nothing is written to it; on a fresh install an
 * ordinary single-link file is a leftover copy and is replaced.
 */
async function guardWrite(path: string, keep: boolean): Promise<EntryWrite | undefined> {
	const entry = entryAt(path);
	if (entry === 'absent') return 'create';
	if (entry === 'unknown') return undefined;
	if (entry.isSymbolicLink()) return linkWrite(path, keep);
	return fileWrite(entry, keep);
}

/** A link is never written; beside a kept hook one that resolves is left, one that doesn't refused. */
async function linkWrite(path: string, keep: boolean): Promise<EntryWrite | undefined> {
	if (!keep) return undefined;
	try {
		await stat(path);
		return 'leave';
	} catch {
		return undefined;
	}
}

/** A directory or other entry is refused, and on a fresh install so is a hard-linked file. */
function fileWrite(entry: Stats, keep: boolean): EntryWrite | undefined {
	if (!entry.isFile()) return undefined;
	if (keep) return 'leave';
	return entry.nlink > 1 ? undefined : 'replace';
}

/**
 * Copy `from` to `to` without writing through what is at `to`. The copy is made beside it under a
 * new name, then put in place: a create hard-links it there, which fails on any entry made at `to`
 * since it was inspected and never follows one; a replace renames it over the old entry, which
 * replaces the entry rather than its content. Neither `COPYFILE_EXCL` nor `open(..., 'wx')` will
 * do for the create: under Bun on Windows both write through a link whose target is gone. A volume
 * without hard links (FAT, exFAT, some network shares) fails the create, and the install then
 * reports itself incomplete rather than fall back to a create that could write through a link.
 * The copy beside the name ends in `.tmp`, so it never takes a hook's or guard's name, and it is
 * removed on every path; a removal that fails throws, which also reports the install incomplete.
 */
export async function writeEntry(from: string, to: string, write: PlacedWrite): Promise<void> {
	const tmp = `${to}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
	try {
		// Inside the try: a copy that fails part-way, on a full disk say, leaves bytes to remove.
		await copyFile(from, tmp);
		if (write === 'create') await link(tmp, to);
		else await renameWithRetry(tmp, to);
	} finally {
		await rm(tmp, { force: true });
	}
}
