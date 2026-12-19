// What a run that ends without merging keeps of its `.aidd` edits. `.aidd` is gitignored, so a
// run's record, changelog and doc edits live only in its worktree until write-back, and write-back
// runs only after a merge. Without this copy, every other exit removed the worktree and deleted
// them. The copy goes beside the run's evidence, in a folder the reports cleanup keeps, and never
// into the canonical store: the run did not land, so nothing canonical may claim it did.

import { metadataPath } from 'aidd-shared/metadata/paths';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { WorktreeMetadataSession } from './worktree-metadata-session.ts';

import { collectRunChanges } from './worktree-metadata-delta.ts';

/** Where a run's kept metadata went: changed files under `files/`, deletions in `deleted.txt`. */
export interface KeptMetadata {
	changed: number;
	deleted: number;
	dir: string;
}

/** The kept-metadata folder for one run, under the project's retained evidence. */
export function keptMetadataDir(projectDir: string, runId: string): string {
	return metadataPath(projectDir, 'reports', 'evidence', 'runs', runId, 'metadata');
}

/**
 * Copy the run's `.aidd` delta against its seed baseline (volatile entries excluded, as for
 * write-back) into `keptMetadataDir`. Undefined when the run changed and deleted nothing.
 * Throws when a source folder can't be listed or the copy fails, so the caller keeps the worktree
 * instead of removing it.
 */
export async function keepRunMetadata(
	projectDir: string,
	worktreeDir: string,
	session: WorktreeMetadataSession,
	runId: string,
): Promise<KeptMetadata | undefined> {
	const sourceRoot = metadataPath(worktreeDir);
	// Strict: a folder that can't be listed fails the copy, so teardown keeps the only copy.
	const changes = await collectRunChanges(sourceRoot, session, true);
	if (changes.changed.size === 0 && changes.deleted.length === 0) return undefined;
	const dir = keptMetadataDir(projectDir, runId);
	for (const rel of changes.changed.keys()) {
		const target = join(dir, 'files', rel);
		await mkdir(dirname(target), { recursive: true });
		await copyFile(join(sourceRoot, rel), target);
	}
	if (changes.deleted.length > 0) {
		await mkdir(dir, { recursive: true });
		await writeFile(
			join(dir, 'deleted.txt'),
			changes.deleted.map((rel) => `${rel}\n`).join(''),
		);
	}
	return { changed: changes.changed.size, deleted: changes.deleted.length, dir };
}

/** The sentence a run's end message adds for its kept metadata. */
export function keptMetadataSentence(kept: KeptMetadata): string {
	const deleted = kept.deleted === 0 ? '' : ` and a list of ${kept.deleted} it deleted`;
	return `Its .aidd edits were not written back; ${kept.changed} changed file(s)${deleted} are kept at ${kept.dir}.`;
}
