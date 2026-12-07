import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { readAppVersion } from '../app-version.ts';
import { metadataPath } from '../paths.ts';
import { type RawRecord, RecordRefusal } from './types.ts';

/** A record folder's feature.json as read: its exact bytes and its parsed object. */
export interface RecordFile {
	raw: Buffer;
	/** The parsed object, or null when the file is not a JSON object. */
	value: null | RawRecord;
}

/**
 * The project's records as one read: every `features/<dir>/feature.json`, the roadmap and the
 * findings ledger, each with the exact bytes read, and the app version validation reads. Plans are
 * made and validated from this and nothing else.
 */
export interface ProjectSnapshot {
	appVersion: null | string;
	ledger: Buffer | null;
	metadataDir: string;
	projectDir: string;
	records: Map<string, RecordFile>;
	roadmap: Buffer | null;
}

export const ROADMAP_FILE = 'roadmap.json';
export const LEDGER_FILE = 'findings-ledger.jsonl';

/** The `.aidd`-relative path of a record's feature.json. */
export function recordPath(directory: string): string {
	return `features/${directory}/feature.json`;
}

/** Hex sha256 of bytes, or the word `absent`. */
export function sha256OrAbsent(bytes: Buffer | null | string): string {
	return bytes === null ? 'absent' : createHash('sha256').update(bytes).digest('hex');
}

/** A file's bytes, or null when it does not exist. Any other read error is raised. */
export async function readOptional(path: string): Promise<Buffer | null> {
	try {
		return await readFile(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
}

function parseObject(raw: Buffer): null | RawRecord {
	try {
		const value = JSON.parse(raw.toString('utf8')) as unknown;
		return value !== null && typeof value === 'object' && !Array.isArray(value)
			? (value as RawRecord)
			: null;
	} catch {
		return null;
	}
}

async function readRecords(metadataDir: string): Promise<Map<string, RecordFile>> {
	const records = new Map<string, RecordFile>();
	let entries: string[];
	try {
		entries = await readdir(join(metadataDir, 'features'));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return records;
		throw error;
	}
	for (const entry of entries.sort()) {
		const raw = await readOptional(join(metadataDir, 'features', entry, 'feature.json'));
		if (raw !== null) records.set(entry, { raw, value: parseObject(raw) });
	}
	return records;
}

/** Read the project's records, roadmap, ledger and app version once. */
export async function readProjectSnapshot(projectDir: string): Promise<ProjectSnapshot> {
	const metadataDir = metadataPath(projectDir);
	return {
		appVersion: await readAppVersion(projectDir),
		ledger: await readOptional(join(metadataDir, LEDGER_FILE)),
		metadataDir,
		projectDir,
		records: await readRecords(metadataDir),
		roadmap: await readOptional(join(metadataDir, ROADMAP_FILE)),
	};
}

/** The parsed record in `directory`, or a refusal saying why there is none. */
export function requireRecord(
	snapshot: ProjectSnapshot,
	directory: string,
): { value: RawRecord } & RecordFile {
	const record = snapshot.records.get(directory);
	if (record === undefined) {
		throw new RecordRefusal(`no record ${directory} under ${snapshot.metadataDir}/features`);
	}
	if (record.value === null) {
		throw new RecordRefusal(`${recordPath(directory)} is not a JSON object`);
	}
	return { ...record, value: record.value };
}

/** The `.aidd`-relative paths whose bytes differ between two reads of the same project. */
function snapshotDifferences(earlier: ProjectSnapshot, later: ProjectSnapshot): string[] {
	const directories = new Set([...earlier.records.keys(), ...later.records.keys()]);
	const differing = [...directories]
		.sort()
		.filter(
			(directory) =>
				sha256OrAbsent(earlier.records.get(directory)?.raw ?? null) !==
				sha256OrAbsent(later.records.get(directory)?.raw ?? null),
		)
		.map(recordPath);
	if (sha256OrAbsent(earlier.roadmap) !== sha256OrAbsent(later.roadmap))
		differing.push(ROADMAP_FILE);
	if (sha256OrAbsent(earlier.ledger) !== sha256OrAbsent(later.ledger))
		differing.push(LEDGER_FILE);
	if (earlier.appVersion !== later.appVersion) differing.push('the app version');
	return differing;
}

/**
 * Refuse unless every record, the roadmap, the ledger and the app version are still what the plan
 * was made and validated from. Validation is a function of those bytes, so when none differ its result stands;
 * any other writer that finished in between (a kit, a hand edit) is caught here.
 */
export async function requireSnapshotCurrent(snapshot: ProjectSnapshot): Promise<void> {
	const differing = snapshotDifferences(snapshot, await readProjectSnapshot(snapshot.projectDir));
	if (differing.length > 0) {
		throw new RecordRefusal(
			`the project's records changed after the plan was made (${differing.join(', ')}); ` +
				'run the command again to plan from the current state',
		);
	}
}

/** Every file inside a record folder, as `.aidd`-relative paths, nested folders included. */
export async function recordFolderFiles(
	snapshot: ProjectSnapshot,
	directory: string,
): Promise<string[]> {
	const root = join(snapshot.metadataDir, 'features', directory);
	const entries = await readdir(root, { recursive: true, withFileTypes: true });
	const odd = entries.find((entry) => !entry.isFile() && !entry.isDirectory());
	if (odd !== undefined) {
		// A link or device would survive the removal and leave the folder half gone.
		throw new RecordRefusal(
			`features/${directory} holds ${odd.name}, which is not a plain file`,
		);
	}
	return entries
		.filter((entry) => entry.isFile())
		.map((entry) => {
			const relative = join(entry.parentPath, entry.name).slice(root.length + 1);
			return `features/${directory}/${relative.replaceAll('\\', '/')}`;
		})
		.sort();
}
