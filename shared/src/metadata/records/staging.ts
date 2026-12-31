import {
	type FileHandle,
	mkdir,
	open,
	readdir,
	readFile,
	rm,
	rmdir,
	writeFile,
} from 'node:fs/promises';
import { dirname, join, relative, toNamespacedPath } from 'node:path';

import { sha256OrAbsent } from './snapshot.ts';
import { type FileChange, type RecordPlan, RecordRefusal } from './types.ts';

// Before an apply publishes anything: its archive of the originals, and the new content staged
// beside each target. Everything here is recorded as it is created, so a refusal removes exactly
// what this apply made and leaves anything another operation left in place.

/**
 * What one apply created before it published. If the apply stops, these are removed and nothing
 * else is: a stage or archive another operation left stays as its evidence.
 */
export interface Created {
	archive: boolean;
	/** The first folder each stage's mkdir made, when it made one. */
	folders: string[];
	stages: string[];
}

export function nothingCreated(): Created {
	return { archive: false, folders: [], stages: [] };
}

export const STAGE_SUFFIX = '.records-stage';

/** Where a planned file stages before it is renamed over its target. */
export function stagePath(metadataDir: string, change: FileChange): string {
	return `${join(metadataDir, change.path)}${STAGE_SUFFIX}`;
}

/** A folder's entries, or null when it does not exist. Any other read error is raised. */
export async function readOptionalDir(path: string): Promise<null | string[]> {
	try {
		return await readdir(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
}

/** The first free archive folder for an operation on `id`, `.aidd`-relative. */
export async function archiveFolder(
	metadataDir: string,
	operation: RecordPlan['operation'],
	id: string,
	now: Date,
): Promise<string> {
	const base = `reports/records/${now.toISOString().slice(0, 10)}-${operation}-${id}`;
	for (let attempt = 1; ; attempt++) {
		const candidate = attempt === 1 ? base : `${base}-${attempt}`;
		if ((await readOptionalDir(join(metadataDir, candidate))) === null) return candidate;
	}
}

/**
 * A pinned fold's archive folder, named by its whole `--at` time: the target's note cites this
 * path, so the planned hash must not depend on the day or on which suffix is free. A taken name
 * is refused, since only a reused exact time can collide.
 */
export async function pinnedArchiveFolder(
	metadataDir: string,
	operation: RecordPlan['operation'],
	id: string,
	at: Date,
): Promise<string> {
	const folder = `reports/records/${at.toISOString().replace(/[:.]/gu, '')}-${operation}-${id}`;
	if ((await readOptionalDir(join(metadataDir, folder))) !== null) {
		throw new RecordRefusal(
			`.aidd/${folder} already exists; pin --at to a time not used before`,
		);
	}
	return folder;
}

/** Create the archive folder. One that already exists belongs to another operation: refuse. */
export async function createArchive(
	metadataDir: string,
	archive: string,
	created: Created,
): Promise<void> {
	const root = join(metadataDir, archive);
	await mkdir(dirname(root), { recursive: true });
	try {
		await mkdir(root);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
		throw new RecordRefusal(
			`.aidd/${archive} already exists and is kept; run the command again for a new archive folder`,
		);
	}
	created.archive = true;
}

/** Copy every file the plan touches, byte for byte, into the created archive, with a manifest. */
export async function writeArchive(
	metadataDir: string,
	archive: string,
	plan: RecordPlan,
): Promise<void> {
	const root = join(metadataDir, archive);
	for (const change of plan.changes) {
		if (change.before === null) continue;
		const copy = join(root, 'files', change.path);
		await mkdir(dirname(copy), { recursive: true });
		await writeFile(copy, change.before, { flush: true });
		if (sha256OrAbsent(await readFile(copy)) !== sha256OrAbsent(change.before)) {
			throw new Error(`the archive copy of ${change.path} does not match the original`);
		}
	}
	const files = plan.changes.map((change) => ({
		after: sha256OrAbsent(change.after),
		before: sha256OrAbsent(change.before),
		path: change.path,
	}));
	const manifest = { files, id: plan.id, operation: plan.operation, summary: plan.summary };
	await writeFile(join(root, 'manifest.json'), `${JSON.stringify(manifest, null, '\t')}\n`);
}

/** Writes a stage's content through the handle its reservation opened; replaceable in tests. */
export type StageWrite = (handle: FileHandle, content: string) => Promise<void>;

function writeThrough(handle: FileHandle, content: string): Promise<void> {
	return handle.writeFile(content);
}

/** Write a stage, flush it to the disk and close its handle. A close that fails after a failed write never hides it. */
async function writeAndClose(
	handle: FileHandle,
	content: string,
	write: StageWrite,
): Promise<void> {
	try {
		await write(handle, content);
		await handle.sync();
	} catch (error) {
		await handle.close().catch(() => undefined);
		throw error;
	}
	await handle.close();
}

/**
 * Create the stage file exclusively. One that is already there was left by another operation (a
 * failed restore keeps its stages as evidence), so it refuses and leaves that stage alone.
 */
async function reserveStage(stage: string, change: FileChange): Promise<FileHandle> {
	try {
		return await open(stage, 'wx');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
		throw new RecordRefusal(
			`.aidd/${change.path}${STAGE_SUFFIX} already exists and is kept; check it, remove it, ` +
				'then run the command again',
		);
	}
}

/**
 * Write each new file's content beside its target, recording each stage and folder it creates.
 * A stage is this apply's from the moment it is reserved, so a write that fails part-way leaves a
 * stage the cleanup knows to remove.
 */
export async function stageChanges(
	metadataDir: string,
	changes: FileChange[],
	created: Created,
	write: StageWrite = writeThrough,
): Promise<void> {
	for (const change of changes) {
		if (change.after === null) continue;
		const stage = stagePath(metadataDir, change);
		const folder = await mkdir(dirname(stage), { recursive: true });
		if (folder !== undefined) created.folders.push(folder);
		const handle = await reserveStage(stage, change);
		created.stages.push(stage);
		await writeAndClose(handle, change.after, write);
	}
}

/**
 * Remove a folder this apply created, only if it is empty, so nothing inside it is ever deleted.
 * One already gone counts as removed; one still holding anything throws, and is reported as left.
 */
async function removeEmptyFolder(folder: string): Promise<void> {
	try {
		await rmdir(folder);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	}
}

/**
 * Remove what this apply created, and only that: its stages, the folders it made, its archive.
 * Every removal is attempted even when one fails, and the paths that stayed are returned, from the
 * project root, so the caller can report them beside the failure that started the cleanup.
 */
export async function removeCreated(
	metadataDir: string,
	archive: string,
	created: Created,
): Promise<string[]> {
	const left: string[] = [];
	async function attempt(path: string, remove: () => Promise<void>): Promise<void> {
		await remove().catch(() => {
			// mkdir reports a created folder in \\?\ form on Windows, so compare both in that form.
			const from = relative(toNamespacedPath(metadataDir), toNamespacedPath(path));
			left.push(`.aidd/${from.replaceAll('\\', '/')}`);
		});
	}
	for (const stage of created.stages) await attempt(stage, () => rm(stage, { force: true }));
	for (const folder of [...created.folders].reverse()) {
		await attempt(folder, () => removeEmptyFolder(folder));
	}
	const root = join(metadataDir, archive);
	if (created.archive) await attempt(root, () => rm(root, { force: true, recursive: true }));
	return left;
}
