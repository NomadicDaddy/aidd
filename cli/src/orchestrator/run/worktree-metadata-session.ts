// `.aidd/` is gitignored in every supported profile, so a worktree checked out from HEAD
// contains no project metadata — no features, roadmap, or project docs. A store rooted there
// sees an empty project: selection finds nothing and the run ends `no_work` (exit 0) no matter
// how much eligible work the canonical store holds. This session bridges that gap: it seeds the
// worktree with a copy of the canonical `.aidd` (minus volatile per-run state) before anything
// reads the run store, records a baseline hash per file, and after a successful merge-back
// writes only the files the run actually changed back to the canonical store.
//
// Write-back is baseline-hash conflict-aware: for every file the run changed or deleted, it
// compares the file's CURRENT canonical hash against the seed-time baseline. A mismatch means
// another actor (operator or a concurrent run) edited that file while this run was in flight, so
// applying the run's version would silently clobber their edit — UNLESS the canonical file
// already matches the run's desired end state (identical concurrent edit, or both sides deleted
// it), in which case applying is a no-op, not a clobber. On ANY real conflict the whole delta is
// withheld — the run parks (exit 77, worktree preserved, canonical metadata untouched) instead of
// overwriting, mirroring the git merge-conflict park semantics. Files the run never touched are
// never checked, so concurrent canonical edits to untouched files never block write-back.
//
// Finalization runs the same detection BEFORE the source merge (detectWorktreeMetadataConflicts)
// so a conflict parks the run with nothing — code or metadata — reaching the live tree; the
// re-check inside writeBackWorktreeMetadata is a last-resort guard for edits racing in between.

import { pruneEmptyParents } from 'aidd-shared/lib/pruneEmptyParents';
import {
	MetadataWriteBusyError,
	withMetadataWriteClaim,
} from 'aidd-shared/metadata/metadata-write-claim';
import { metadataPath, STOP_FILE } from 'aidd-shared/metadata/paths';
import { readOptional } from 'aidd-shared/metadata/records/snapshot';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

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

export interface WorktreeMetadataSession {
	/** sha256 per metadata file (path relative to `.aidd`, `/`-separated), captured at seed
	 * time. Write-back copies only files whose content no longer matches this baseline. */
	baseline: Map<string, string>;
	seededFiles: number;
	/** sha256 of each file seeded with content other than the canonical one. The run's own changes
	 * are judged against this; conflicts are still judged against `baseline`. */
	shown?: Map<string, string>;
}

export interface WorktreeMetadataDelta {
	applied: string[];
	deleted: string[];
}

/** A `.aidd` metadata file the run changed (or deleted) that ALSO changed canonically while the
 * run was in flight. The seed-time baseline hash disagrees with the file's CURRENT canonical
 * hash, so applying the run's version would silently clobber another actor's edit. */
export interface WorktreeMetadataConflict {
	/** `.aidd` paths the run changed or deleted whose canonical hash no longer matches the seed
	 * baseline — applying them would overwrite a concurrent edit. */
	conflicted: string[];
}

function hashContent(content: Uint8Array): string {
	return createHash('sha256').update(content).digest('hex');
}

async function walkMetadataFiles(root: string, relative = ''): Promise<string[]> {
	let entries;
	try {
		entries = await readdir(relative === '' ? root : join(root, relative), {
			withFileTypes: true,
		});
	} catch {
		return [];
	}
	const files: string[] = [];
	for (const entry of entries) {
		if (relative === '' && volatileEntries.has(entry.name)) continue;
		const rel = relative === '' ? entry.name : `${relative}/${entry.name}`;
		if (entry.isDirectory()) files.push(...(await walkMetadataFiles(root, rel)));
		else if (entry.isFile()) files.push(rel);
	}
	return files.sort();
}

// Parity compares feature MANIFESTS (feature.json files), not directories: seeding copies
// files, so an empty directory under canonical `features/` (a pruning miss, an operator's
// scratch dir) can never be mirrored and a directory-count check would brick every worktree
// run against that project.
const featureManifestPattern = /^features\/[^/]+\/feature\.json$/;

function countFeatureManifests(files: string[]): number {
	return files.filter((rel) => featureManifestPattern.test(rel)).length;
}

/** Copy the canonical `.aidd` into a freshly created worktree and record baseline hashes.
 * Throws when the seeded feature set does not match the canonical one — a partial seed would
 * silently shrink the run's visible backlog, which is exactly the failure this module exists
 * to prevent. */
export async function seedWorktreeMetadata(
	projectDir: string,
	worktreeDir: string,
	show: (path: string, content: Buffer) => Buffer = (_path, content) => content,
): Promise<WorktreeMetadataSession> {
	const sourceRoot = metadataPath(projectDir);
	const targetRoot = metadataPath(worktreeDir);
	const files = await walkMetadataFiles(sourceRoot);
	const baseline = new Map<string, string>();
	const shown = new Map<string, string>();
	for (const rel of files) {
		const content = await readFile(join(sourceRoot, rel));
		const seen = show(rel, content);
		const target = join(targetRoot, rel);
		await mkdir(dirname(target), { recursive: true });
		await writeFile(target, seen);
		baseline.set(rel, hashContent(content));
		if (!seen.equals(content)) shown.set(rel, hashContent(seen));
	}
	const canonicalManifests = countFeatureManifests(files);
	const seededManifests = countFeatureManifests(await walkMetadataFiles(targetRoot));
	if (seededManifests !== canonicalManifests) {
		throw new Error(
			`[worktree] metadata seeding incomplete: ${seededManifests}/${canonicalManifests} feature manifests reached the worktree store`,
		);
	}
	return { baseline, seededFiles: files.length, ...(shown.size > 0 ? { shown } : {}) };
}

/** Remove what an earlier step was seeded with and changed, before seeding the worktree again.
 * Only for a worktree whose changes were all published. */
export async function clearWorktreeMetadata(worktreeDir: string): Promise<void> {
	const root = metadataPath(worktreeDir);
	for (const rel of await walkMetadataFiles(root)) {
		await rm(join(root, rel), { force: true });
		await pruneEmptyParents(root, rel);
	}
}

/** The run's metadata delta relative to the seed baseline: files whose worktree content differs
 * (rel → hash of the run's new content) and baseline files the run removed. */
interface WorktreeRunChanges {
	changed: Map<string, string>;
	deleted: string[];
}

// Only files the run changed or deleted are subject to conflict detection; untouched files are
// never checked and never block write-back.
export async function collectRunChanges(
	sourceRoot: string,
	session: WorktreeMetadataSession,
): Promise<WorktreeRunChanges> {
	const files = await walkMetadataFiles(sourceRoot);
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

// Conflict check: for each file the run changed or deleted, compare the CURRENT canonical hash
// against the seed baseline. A baseline mismatch means another actor edited the file mid-run —
// EXCEPT when the canonical file already matches the run's desired end state (identical
// concurrent edit, or a file both sides deleted): applying would be a no-op, so parking over it
// would force a pointless manual reconciliation.
async function findConflicts(
	targetRoot: string,
	changes: WorktreeRunChanges,
	session: WorktreeMetadataSession,
): Promise<string[]> {
	const desired = new Map<string, string | undefined>(changes.changed);
	for (const rel of changes.deleted) desired.set(rel, undefined);
	const conflicted: string[] = [];
	for (const [rel, desiredHash] of desired) {
		let currentCanonicalHash: string | undefined;
		try {
			currentCanonicalHash = hashContent(await readFile(join(targetRoot, rel)));
		} catch {
			currentCanonicalHash = undefined;
		}
		if (currentCanonicalHash === session.baseline.get(rel)) continue;
		if (currentCanonicalHash === desiredHash) continue;
		conflicted.push(rel);
	}
	return conflicted.sort();
}

/** Detect (without applying anything) the `.aidd` files the run changed or deleted that ALSO
 * changed canonically mid-run. Finalization calls this BEFORE the source merge so a conflict
 * parks the run while nothing — code or metadata — has reached the live tree. */
export async function detectWorktreeMetadataConflicts(
	projectDir: string,
	worktreeDir: string,
	session: WorktreeMetadataSession,
): Promise<string[]> {
	const changes = await collectRunChanges(metadataPath(worktreeDir), session);
	return findConflicts(metadataPath(projectDir), changes, session);
}

/** One file of the run's delta: its `.aidd`-relative path, the run's content (null when the run
 * removed it) and the canonical content it replaces (null when there is none). */
export interface MetadataWriteBackFile {
	canonical: Buffer | null;
	content: Buffer | null;
	path: string;
}

/** The run's delta as bytes, for a caller that writes it back itself, or the conflicts that withhold
 * it. The canonical bytes returned are the ones the conflict check passed. */
export async function readWriteBackFiles(
	projectDir: string,
	worktreeDir: string,
	session: WorktreeMetadataSession,
): Promise<{ files: MetadataWriteBackFile[] } | WorktreeMetadataConflict> {
	const sourceRoot = metadataPath(worktreeDir);
	const targetRoot = metadataPath(projectDir);
	const changes = await collectRunChanges(sourceRoot, session);
	const files: MetadataWriteBackFile[] = [];
	const conflicted: string[] = [];
	for (const path of [...changes.changed.keys(), ...changes.deleted]) {
		const canonical = await readOptional(join(targetRoot, path));
		const hash = canonical === null ? undefined : hashContent(canonical);
		if (hash === session.baseline.get(path) || hash === changes.changed.get(path))
			files.push({ canonical, content: await readOptional(join(sourceRoot, path)), path });
		else conflicted.push(path);
	}
	return conflicted.length > 0 ? { conflicted: conflicted.sort() } : { files };
}

/** Apply the run's metadata delta to the canonical `.aidd`: copy back files created or changed
 * since seeding, delete files the run removed. Files the run never touched are left alone, so
 * canonical edits made while the run was in flight survive.
 *
 * Conflict detection here is a LAST-RESORT re-check: the caller already ran
 * `detectWorktreeMetadataConflicts` before merging, but a canonical edit can still land in the
 * window between that check and this write. When any to-be-applied/deleted file's canonical hash
 * matches neither the seed baseline nor the run's own end state, the whole delta is withheld and
 * the conflicts are returned — the caller parks the run instead of overwriting. Canonical
 * metadata is left completely untouched when conflicts exist.
 *
 * All of that runs under the project's metadata write claim, which panel edits, `aidd records` and a
 * hold's publication also take. If it stays taken, every changed path counts as a conflict. */
export async function writeBackWorktreeMetadata(
	projectDir: string,
	worktreeDir: string,
	session: WorktreeMetadataSession,
): Promise<WorktreeMetadataConflict | WorktreeMetadataDelta> {
	const sourceRoot = metadataPath(worktreeDir);
	const targetRoot = metadataPath(projectDir);
	// The run has ended, so its own side can be read before anyone has to wait for the claim.
	const changes = await collectRunChanges(sourceRoot, session);
	if (changes.changed.size === 0 && changes.deleted.length === 0)
		return { applied: [], deleted: [] };
	try {
		return await withMetadataWriteClaim(projectDir, () =>
			applyRunChanges(sourceRoot, targetRoot, changes, session),
		);
	} catch (err) {
		if (!(err instanceof MetadataWriteBusyError)) throw err;
		console.warn(`[worktree] the run's .aidd changes were not written: ${err.message}.`);
		return { conflicted: [...changes.changed.keys(), ...changes.deleted].sort() };
	}
}

async function applyRunChanges(
	sourceRoot: string,
	targetRoot: string,
	changes: WorktreeRunChanges,
	session: WorktreeMetadataSession,
): Promise<WorktreeMetadataConflict | WorktreeMetadataDelta> {
	const conflicted = await findConflicts(targetRoot, changes, session);
	if (conflicted.length > 0) return { conflicted };

	// No conflicts: apply the delta normally.
	const applied: string[] = [];
	for (const rel of changes.changed.keys()) {
		const content = await readFile(join(sourceRoot, rel));
		const target = join(targetRoot, rel);
		await mkdir(dirname(target), { recursive: true });
		await writeFile(target, content);
		applied.push(rel);
	}
	const deleted: string[] = [];
	for (const rel of changes.deleted) {
		await rm(join(targetRoot, rel), { force: true });
		await pruneEmptyParents(targetRoot, rel);
		deleted.push(rel);
	}
	return { applied, deleted };
}
