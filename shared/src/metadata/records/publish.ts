import { mkdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { readOptional, sha256OrAbsent } from './snapshot.ts';
import { readOptionalDir, stagePath } from './staging.ts';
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

/** Remove the stage files of a fully staged plan; every one of them is this apply's. */
async function removeStages(metadataDir: string, changes: FileChange[]): Promise<void> {
	for (const change of changes) {
		if (change.after !== null) await rm(stagePath(metadataDir, change), { force: true });
	}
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
	await writeFile(temp, bytes);
	await rename(temp, target);
}

/** The planned paths whose bytes on disk are not the plan's before (or after) state. */
async function differingFrom(
	metadataDir: string,
	changes: FileChange[],
	side: 'after' | 'before',
): Promise<string[]> {
	const differing: string[] = [];
	for (const change of changes) {
		const now = await readOptional(join(metadataDir, change.path));
		if (sha256OrAbsent(now) !== sha256OrAbsent(change[side])) differing.push(change.path);
	}
	return differing;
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
 */
async function rollBack(
	metadataDir: string,
	archive: string,
	touched: FileChange[],
	context: { all: FileChange[]; failedPath: string; restoreIo: RestoreIo },
): Promise<void> {
	for (const change of [...touched].reverse()) {
		await context.restoreIo(metadataDir, archive, change).catch(() => undefined);
	}
	const differing = await differingFrom(metadataDir, context.all, 'before');
	if (differing.length > 0) {
		throw new RecordRestoreFailure(
			context.failedPath,
			differing,
			manualSteps(archive, context.all, differing),
		);
	}
	await removeStages(metadataDir, context.all);
}

/** Restores one file from the archive; replaceable so tests can fail the restore as well. */
export type RestoreIo = (metadataDir: string, archive: string, change: FileChange) => Promise<void>;

/**
 * Confirm every published file holds exactly the planned bytes. One that does not is a failed
 * publish like any other: the whole operation is rolled back before the failure is raised.
 */
async function verifyPublished(
	metadataDir: string,
	archive: string,
	changes: FileChange[],
	restoreIo: RestoreIo,
): Promise<void> {
	const failedPath = (await differingFrom(metadataDir, changes, 'after'))[0];
	if (failedPath === undefined) return;
	await rollBack(metadataDir, archive, changes, { all: changes, failedPath, restoreIo });
	throw new RecordPublishFailure(
		failedPath,
		new Error('it did not hold the planned content after publishing'),
	);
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
			await rollBack(metadataDir, archive, [...published, change], {
				all: changes,
				failedPath: change.path,
				restoreIo,
			});
			throw new RecordPublishFailure(change.path, error);
		}
		published.push(change);
	}
	await verifyPublished(metadataDir, archive, changes, restoreIo);
}
