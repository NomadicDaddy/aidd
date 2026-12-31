import { mkdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { readOptional, sha256OrAbsent } from './snapshot.ts';
import { readOptionalDir, STAGE_SUFFIX, stagePath } from './staging.ts';
import { type FileChange, RecordPublishFailure, RecordRestoreFailure } from './types.ts';

/** The file operations a publish makes, replaceable so tests can fail one on purpose. */
export interface PublishIo {
	rename(from: string, to: string): Promise<void>;
	rm(path: string): Promise<void>;
}

export const nodePublishIo: PublishIo = {
	rename: (from, to) => rename(from, to),
	rm: (path) => rm(path),
};

/**
 * Remove the stage files of a fully staged plan; every one of them is this apply's. Each removal is
 * attempted even when one fails, and the stages that remain are returned as `.aidd/` paths.
 */
async function removeStages(metadataDir: string, changes: FileChange[]): Promise<string[]> {
	const left: string[] = [];
	for (const change of changes) {
		if (change.after === null) continue;
		await rm(stagePath(metadataDir, change), { force: true }).catch(() => {
			left.push(`.aidd/${change.path}${STAGE_SUFFIX}`);
		});
	}
	return left;
}

/** Remove now-empty folders from `path`'s folder up to, but not including, `stop`. */
async function pruneEmptyFolders(path: string, stop: string): Promise<void> {
	for (
		let dir = dirname(path);
		dir.length > stop.length && dir.startsWith(stop);
		dir = dirname(dir)
	) {
		const entries = await readOptionalDir(dir);
		if (entries === null) continue;
		if (entries.length > 0) return;
		await rmdir(dir);
	}
}

async function publishOne(metadataDir: string, change: FileChange, io: PublishIo): Promise<void> {
	const target = join(metadataDir, change.path);
	if (change.after === null) {
		await io.rm(target);
		await pruneEmptyFolders(target, join(metadataDir, 'features'));
		return;
	}
	await mkdir(dirname(target), { recursive: true });
	await io.rename(stagePath(metadataDir, change), target);
}

/** Put one published file back as it was: its archived bytes, or gone when it was new. */
async function restoreOne(metadataDir: string, archive: string, change: FileChange): Promise<void> {
	const target = join(metadataDir, change.path);
	if (change.before === null) {
		await rm(target, { force: true });
		await pruneEmptyFolders(target, join(metadataDir, 'features'));
		return;
	}
	const bytes = await readFile(join(metadataDir, archive, 'files', change.path));
	await mkdir(dirname(target), { recursive: true });
	const temp = `${target}.records-restore`;
	await writeFile(temp, bytes, { flush: true });
	await rename(temp, target);
}

/** A planned path not confirmed in the expected state: it differs, or it could not be read. */
interface Mismatch {
	path: string;
	/** Why the file could not be read, when that is what left it unconfirmed. */
	unreadable?: string;
}

/**
 * The planned paths not confirmed to hold the plan's before (or after) state. A file that cannot
 * be read is not confirmed, so it is a mismatch like any other rather than an escape from rollback.
 */
async function mismatches(
	metadataDir: string,
	changes: FileChange[],
	side: 'after' | 'before',
): Promise<Mismatch[]> {
	const found: Mismatch[] = [];
	for (const change of changes) {
		let now: Buffer | null;
		try {
			now = await readOptional(join(metadataDir, change.path));
		} catch (err) {
			found.push({
				path: change.path,
				unreadable: err instanceof Error ? err.message : String(err),
			});
			continue;
		}
		if (sha256OrAbsent(now) !== sha256OrAbsent(change[side])) found.push({ path: change.path });
	}
	return found;
}

function describeMismatch(mismatch: Mismatch): string {
	return mismatch.unreadable === undefined
		? mismatch.path
		: `${mismatch.path} (unverified: it could not be read: ${mismatch.unreadable})`;
}

/** The by-hand restore for each path still wrong, from `.aidd`. */
function manualSteps(archive: string, changes: FileChange[], paths: string[]): string[] {
	return paths.map((path) => {
		const change = changes.find((candidate) => candidate.path === path);
		return change?.before === null
			? `delete .aidd/${path} (it did not exist before)`
			: `copy .aidd/${archive}/files/${path} over .aidd/${path}`;
	});
}

/**
 * Put back everything this publish touched. Each restore is attempted even when one fails; only a
 * complete restore removes the stages, so a failed one leaves every piece of evidence in place.
 * Once the restore is confirmed, a stage that won't come out must not replace the publish failure
 * being reported: the project is back as it was, and the stages that remain are returned so the
 * failure can list them beside it (the next apply refuses each by name).
 */
async function rollBack(
	metadataDir: string,
	archive: string,
	touched: FileChange[],
	context: { all: FileChange[]; failedPath: string; restoreIo: RestoreIo },
): Promise<string[]> {
	for (const change of [...touched].reverse()) {
		await context.restoreIo(metadataDir, archive, change).catch(() => undefined);
	}
	const left = await mismatches(metadataDir, context.all, 'before');
	if (left.length > 0) {
		throw new RecordRestoreFailure(
			context.failedPath,
			left.map(describeMismatch),
			manualSteps(
				archive,
				context.all,
				left.map((mismatch) => mismatch.path),
			),
		);
	}
	return removeStages(metadataDir, context.all);
}

/** Restores one file from the archive; replaceable so tests can fail the restore as well. */
export type RestoreIo = (metadataDir: string, archive: string, change: FileChange) => Promise<void>;

/**
 * Confirm every published file holds exactly the planned bytes. One that does not, or that cannot
 * be read back, is a failed publish like any other: the whole operation is rolled back before the
 * failure is raised.
 */
async function verifyPublished(
	metadataDir: string,
	archive: string,
	changes: FileChange[],
	restoreIo: RestoreIo,
): Promise<void> {
	const failed = (await mismatches(metadataDir, changes, 'after'))[0];
	if (failed === undefined) return;
	const leftovers = await rollBack(metadataDir, archive, changes, {
		all: changes,
		failedPath: failed.path,
		restoreIo,
	});
	const reason =
		failed.unreadable === undefined
			? 'it did not hold the planned content after publishing'
			: `it could not be read back to verify it: ${failed.unreadable}`;
	throw new RecordPublishFailure(failed.path, new Error(reason), leftovers);
}

/**
 * Publish every staged change in order, then verify them all. If a write fails, or a written file
 * does not hold its planned bytes, everything already published is restored from the archive and
 * the failure names the file; the project then matches its before state.
 */
export async function publishChanges(
	metadataDir: string,
	archive: string,
	changes: FileChange[],
	io: { restore?: RestoreIo } & PublishIo = nodePublishIo,
): Promise<void> {
	const restoreIo = io.restore ?? restoreOne;
	const published: FileChange[] = [];
	for (const change of changes) {
		try {
			await publishOne(metadataDir, change, io);
		} catch (error) {
			const leftovers = await rollBack(metadataDir, archive, [...published, change], {
				all: changes,
				failedPath: change.path,
				restoreIo,
			});
			throw new RecordPublishFailure(change.path, error, leftovers);
		}
		published.push(change);
	}
	await verifyPublished(metadataDir, archive, changes, restoreIo);
}
