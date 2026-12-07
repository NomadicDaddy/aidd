import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { activeRunsDir } from '../active-runs.ts';
import { isCliRunTerminal, parseCliActiveRunRecord } from '../active-runs/record.ts';
import { readOptional, sha256OrAbsent } from './snapshot.ts';
import { type FileChange, RecordRefusal } from './types.ts';

/**
 * The runs that block a record write: every run record that is not finished. A stale heartbeat
 * still counts, and so does a record that will not parse, because a run whose state cannot be
 * proven over must be treated as running (the same stance pendingStopTarget takes).
 */
export async function activeRunIds(projectDir: string): Promise<string[]> {
	const dir = activeRunsDir(projectDir);
	let entries: string[];
	try {
		entries = await readdir(dir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
		throw error;
	}
	const active: string[] = [];
	for (const entry of entries.filter((name) => name.endsWith('.json')).sort()) {
		if (!(await isFinishedRun(join(dir, entry)))) active.push(entry.replace(/\.json$/u, ''));
	}
	return active;
}

/** True only for a run record that parses and says the run has ended. */
async function isFinishedRun(path: string): Promise<boolean> {
	try {
		const record = parseCliActiveRunRecord(JSON.parse(await readFile(path, 'utf8')));
		return record !== undefined && isCliRunTerminal(record);
	} catch {
		return false;
	}
}

/** Refuse while any run is active in the project. */
export async function requireNoActiveRun(projectDir: string): Promise<void> {
	const active = await activeRunIds(projectDir);
	if (active.length > 0) {
		throw new RecordRefusal(`an aidd run is active in this project: ${active.join(', ')}`);
	}
}

/** The `--expect` value each planned file needs: its sha256 when it exists, `absent` when not. */
export function expectedFlags(changes: FileChange[]): string[] {
	return changes.map((change) => `--expect ${change.path}=${sha256OrAbsent(change.before)}`);
}

/**
 * Refuse unless the caller named every file the operation writes, with the hash it read. A file
 * the caller did not name, or one that changed since they read it, stops the operation.
 */
export function requireExpectations(changes: FileChange[], expect: Map<string, string>): void {
	const problems: string[] = [];
	for (const change of changes) {
		const wanted = expect.get(change.path);
		const actual = sha256OrAbsent(change.before);
		if (wanted === undefined) {
			problems.push(`${change.path}: no --expect given (it is ${actual})`);
		} else if (wanted.toLowerCase() !== actual) {
			problems.push(`${change.path}: expected ${wanted}, found ${actual}`);
		}
	}
	const written = new Set(changes.map((change) => change.path));
	for (const path of expect.keys()) {
		if (!written.has(path)) {
			problems.push(`${path}: --expect given, but the operation does not write it`);
		}
	}
	if (problems.length > 0) {
		throw new RecordRefusal(`file expectations:\n  ${problems.join('\n  ')}`);
	}
}

/** Refuse when a planned file's bytes on disk are no longer the bytes the plan was made from. */
export async function requireUnchangedOnDisk(
	metadataDir: string,
	changes: FileChange[],
): Promise<void> {
	for (const change of changes) {
		const now = await readOptional(join(metadataDir, change.path));
		if (sha256OrAbsent(now) !== sha256OrAbsent(change.before)) {
			throw new RecordRefusal(
				`${change.path} changed on disk while the operation was prepared`,
			);
		}
	}
}
