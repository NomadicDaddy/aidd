// Reading a worktree run's `.aidd` delta against its seed baseline: which metadata files exist
// (volatile per-run state left out), their hashes, and what the run changed or deleted. Seeding,
// write-back (worktree-metadata-session.ts) and the copy a discarded run keeps
// (worktree-metadata-keep.ts) all read metadata this one way.

import { STOP_FILE } from 'aidd-shared/metadata/paths';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Top-level `.aidd` entries that are volatile per-run state: owned by the live project
 * (ledger, heartbeats, stop signal) or persisted separately as run evidence (iterations).
 * Never seeded into a worktree and never written back. */
const volatileEntries = new Set([
	'active-runs',
	'findings-ledger.jsonl',
	'iterations',
	'runs.jsonl',
	STOP_FILE,
]);

/** The copies of an app's fixture data a run verified against (app-data-copy.ts): disposable, so one
 * that could not be removed must not reach the live project either. */
const disposableFolder = 'runtime/app-data';

/** The seed-time hashes a run's changes are judged against (WorktreeMetadataSession). */
interface SeedHashes {
	baseline: Map<string, string>;
	shown?: Map<string, string>;
}

/** The run's metadata delta relative to the seed baseline: files whose worktree content differs
 * (rel → hash of the run's new content) and baseline files the run removed. */
export interface WorktreeRunChanges {
	changed: Map<string, string>;
	deleted: string[];
}

export function hashContent(content: Uint8Array): string {
	return createHash('sha256').update(content).digest('hex');
}

function missing(err: unknown): boolean {
	return err instanceof Error && 'code' in err && err.code === 'ENOENT';
}

/**
 * Every metadata file under `root`, `/`-separated and sorted. A folder that doesn't exist has no
 * files. Any other folder that can't be listed is skipped, unless `strict`: then it throws, so a
 * caller that is about to delete the only copy never mistakes an unreadable folder for an empty one.
 */
export async function walkMetadataFiles(
	root: string,
	strict = false,
	relative = '',
): Promise<string[]> {
	let entries;
	try {
		entries = await readdir(relative === '' ? root : join(root, relative), {
			withFileTypes: true,
		});
	} catch (err) {
		if (strict && !missing(err)) throw err;
		return [];
	}
	const files: string[] = [];
	for (const entry of entries) {
		if (relative === '' && volatileEntries.has(entry.name)) continue;
		const rel = relative === '' ? entry.name : `${relative}/${entry.name}`;
		if (rel === disposableFolder) continue;
		if (entry.isDirectory()) files.push(...(await walkMetadataFiles(root, strict, rel)));
		else if (entry.isFile()) files.push(rel);
	}
	return files.sort();
}

// Only files the run changed or deleted are subject to conflict detection; untouched files are
// never checked and never block write-back. `strict` as for walkMetadataFiles.
export async function collectRunChanges(
	sourceRoot: string,
	session: SeedHashes,
	strict = false,
): Promise<WorktreeRunChanges> {
	const files = await walkMetadataFiles(sourceRoot, strict);
	const present = new Set(files);
	const changed = new Map<string, string>();
	for (const rel of files) {
		const hash = hashContent(await readFile(join(sourceRoot, rel)));
		if ((session.shown?.get(rel) ?? session.baseline.get(rel)) === hash) continue;
		changed.set(rel, hash);
	}
	const deleted = [...session.baseline.keys()].filter((rel) => !present.has(rel));
	return { changed, deleted };
}
