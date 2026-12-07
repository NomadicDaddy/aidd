import { lstat, mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { readOptional, sha256OrAbsent } from './snapshot.ts';
import {
	type FileChange,
	type RecordPlan,
	RecordPublishFailure,
	RecordRestoreFailure,
} from './types.ts';

/** The file operations a publish makes, replaceable so tests can fail one on purpose. */
export interface PublishIo {
	rename(from: string, to: string): Promise<void>;
	rm(path: string): Promise<void>;
}

export const nodePublishIo: PublishIo = {
	rename: (from, to) => rename(from, to),
	rm: (path) => rm(path),
};

const STAGE_SUFFIX = '.records-stage';

/** Where a planned file stages before it is renamed over its target. */
function stagePath(metadataDir: string, change: FileChange): string {
	return `${join(metadataDir, change.path)}${STAGE_SUFFIX}`;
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

async function readOptionalDir(path: string): Promise<null | string[]> {
	try {
		return await readdir(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
}

/** Copy every file the plan touches, byte for byte, into the archive, with a manifest. */
export async function writeArchive(
	metadataDir: string,
	archive: string,
	plan: RecordPlan,
): Promise<void> {
	const root = join(metadataDir, archive);
	await mkdir(root, { recursive: true });
	for (const change of plan.changes) {
		if (change.before === null) continue;
		const copy = join(root, 'files', change.path);
		await mkdir(dirname(copy), { recursive: true });
		await writeFile(copy, change.before);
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

async function exists(path: string): Promise<boolean> {
	return lstat(path).then(
		() => true,
		() => false,
	);
}

/** Write each new file's content beside its target. Refuses to reuse a stage another run left. */
export async function stageChanges(metadataDir: string, changes: FileChange[]): Promise<void> {
	for (const change of changes) {
		if (change.after === null) continue;
		const stage = stagePath(metadataDir, change);
		if (await exists(stage)) {
			throw new Error(
				`${change.path}${STAGE_SUFFIX} already exists; remove it after checking it`,
			);
		}
		await mkdir(dirname(stage), { recursive: true });
		await writeFile(stage, change.after, { flag: 'wx' });
	}
}

/** Remove any stage files this plan wrote. */
export async function removeStages(metadataDir: string, changes: FileChange[]): Promise<void> {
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

/** The planned paths whose bytes on disk are not the plan's before state. */
async function differingFromBefore(metadataDir: string, changes: FileChange[]): Promise<string[]> {
	const differing: string[] = [];
	for (const change of changes) {
		const now = await readOptional(join(metadataDir, change.path));
		if (sha256OrAbsent(now) !== sha256OrAbsent(change.before)) differing.push(change.path);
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
	const differing = await differingFromBefore(metadataDir, context.all);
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
 * Publish every staged change in order. If one fails, everything already published is restored
 * from the archive and the failure names the file; the project then matches its before state.
 */
export async function publishChanges(
	metadataDir: string,
	archive: string,
	changes: FileChange[],
	io: { restore?: RestoreIo } & PublishIo = nodePublishIo,
): Promise<void> {
	const published: FileChange[] = [];
	for (const change of changes) {
		try {
			await publishOne(metadataDir, change, io);
		} catch (error) {
			await rollBack(metadataDir, archive, [...published, change], {
				all: changes,
				failedPath: change.path,
				restoreIo: io.restore ?? restoreOne,
			});
			throw new RecordPublishFailure(change.path, error);
		}
		published.push(change);
	}
}
