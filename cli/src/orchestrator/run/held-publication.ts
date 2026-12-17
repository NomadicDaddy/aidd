// Publishing a held run in one recoverable step. The run's record changes and its pin must agree:
// a record parked at one head while the pin names another would let `aidd land` land the wrong
// commit. So the whole change is first written to a journal at
// `<git common dir>/aidd/publish/<runId>.json`: the new pin, and for each canonical `.aidd` file its
// hash before, its hash after and the new bytes. Then the files are written, the pin moves, and the
// journal goes. A publication cut short is always rolled forward from its journal, never back.
//
// Rolling forward writes a file only while it is still at its "before" hash. A file at neither hash
// was edited by someone else: nothing more is written, and a person settles it with
// `aidd land --settle`. Every caller holds the project's checkout lease.

import { metadataPath } from 'aidd-shared/metadata/paths';
import { readOptional, sha256OrAbsent } from 'aidd-shared/metadata/records/snapshot';
import { type HeldRunPin, parseHeldPin } from 'aidd-shared/runs/held-runs';
import { rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import {
	aiddGitDir,
	readHeldPinFile,
	writeHeldPinFile,
	writeJsonWhole,
	writeWhole,
} from './held-pin-file.ts';
import { pruneEmptyParents } from './worktree-metadata-session.ts';

/** One canonical `.aidd` file a publication changes. `before` and `after` are a sha256 or
 * `absent`; `content` is the new bytes in base64, missing when there is nothing to write. */
export interface PublicationFile {
	after: string;
	before: string;
	content?: string;
	path: string;
}

export interface PublicationJournal {
	files: PublicationFile[];
	pin: HeldRunPin;
}

/** A file rolling forward stopped on: its state now is neither the journal's before nor after. */
export interface StoppedFile {
	now: string;
	path: string;
}

/** Called after each durable step; tests throw from it to interrupt a publication there. */
export type PublicationSeam = (step: 'file' | 'journal' | 'pin') => void;

async function publicationPath(projectDir: string, runId: string): Promise<string> {
	const dir = await aiddGitDir(projectDir);
	if (dir === undefined) throw new Error('the git directory could not be found');
	return join(dir, 'publish', `${runId}.json`);
}

function isMetadataPath(path: string): boolean {
	return path !== '' && !isAbsolute(path) && !path.split(/[\\/]/).includes('..');
}

function isPublicationFile(value: unknown): value is PublicationFile {
	if (typeof value !== 'object' || value === null) return false;
	const { after, before, content = '', path } = value as Record<string, unknown>;
	if (![after, before, content].every((field) => typeof field === 'string')) return false;
	return typeof path === 'string' && isMetadataPath(path);
}

function parsePublication(value: unknown): PublicationJournal | undefined {
	if (typeof value !== 'object' || value === null) return undefined;
	const { files, pin: rawPin } = value as Record<string, unknown>;
	const pin = parseHeldPin(rawPin);
	if (pin === undefined || !Array.isArray(files) || !files.every(isPublicationFile))
		return undefined;
	return { files, pin };
}

/** The run's publication journal, or undefined when there is none. Throws when one exists but is
 * not a whole journal for this run, so a caller never mistakes it for absent. */
async function readPublication(
	projectDir: string,
	runId: string,
): Promise<PublicationJournal | undefined> {
	const path = await publicationPath(projectDir, runId);
	const text = await readOptional(path);
	if (text === null) return undefined;
	const journal = parsePublication(JSON.parse(text.toString('utf8')));
	if (journal?.pin.runId !== runId)
		throw new Error(`the publication journal ${path} is not one for ${runId}`);
	return journal;
}

export async function writePublication(
	projectDir: string,
	journal: PublicationJournal,
): Promise<void> {
	await writeJsonWhole(await publicationPath(projectDir, journal.pin.runId), journal);
}

export async function removePublication(projectDir: string, runId: string): Promise<void> {
	await rm(await publicationPath(projectDir, runId), { force: true });
}

// The pin moves last, so once it is the journal's pin every file was written. From then on those
// files may change freely, and only the journal is left to remove.
async function isPublished(projectDir: string, pin: HeldRunPin): Promise<boolean> {
	const current = await readHeldPinFile(projectDir, pin.runId);
	return JSON.stringify(current) === JSON.stringify(pin);
}

/** The run's publication that was cut short, or undefined when its records and pin agree. */
export async function pendingPublication(
	projectDir: string,
	runId: string,
): Promise<PublicationJournal | undefined> {
	const journal = await readPublication(projectDir, runId);
	if (journal === undefined || (await isPublished(projectDir, journal.pin))) return undefined;
	return journal;
}

async function hashNow(projectDir: string, path: string): Promise<string> {
	return sha256OrAbsent(await readOptional(metadataPath(projectDir, path)));
}

/** The journal's files that someone else changed since it was written. Writes nothing. */
export async function stoppedFiles(
	projectDir: string,
	journal: PublicationJournal,
): Promise<StoppedFile[]> {
	const stopped: StoppedFile[] = [];
	for (const { after, before, path } of journal.files) {
		const now = await hashNow(projectDir, path);
		if (now !== after && now !== before) stopped.push({ now, path });
	}
	return stopped;
}

async function writeFileForward(projectDir: string, file: PublicationFile): Promise<void> {
	const target = metadataPath(projectDir, file.path);
	if (file.after === 'absent') {
		await rm(target, { force: true });
		await pruneEmptyParents(metadataPath(projectDir), file.path);
		return;
	}
	if (file.content === undefined)
		throw new Error(`the publication journal has no content for ${file.path}`);
	await writeWhole(target, Buffer.from(file.content, 'base64'));
}

/**
 * Roll a publication forward: write each file still at its "before" hash, move the pin, remove the
 * journal.
 * @returns The files it stopped on, and how many it had written by then. When any file is already
 * someone else's at the start, it writes nothing.
 */
export async function finishPublication(
	projectDir: string,
	journal: PublicationJournal,
	seam?: PublicationSeam,
): Promise<{ stopped: StoppedFile[]; written: number }> {
	const stopped = await stoppedFiles(projectDir, journal);
	if (stopped.length > 0) return { stopped, written: 0 };
	let written = 0;
	for (const file of journal.files) {
		const now = await hashNow(projectDir, file.path);
		if (now === file.after) continue;
		if (now !== file.before) return { stopped: [{ now, path: file.path }], written };
		await writeFileForward(projectDir, file);
		written++;
		seam?.('file');
	}
	await writeHeldPinFile(projectDir, journal.pin);
	seam?.('pin');
	await removePublication(projectDir, journal.pin.runId);
	return { stopped: [], written };
}

/** Finish the run's publication if one was cut short, and drop a journal whose work is done.
 * Returns the files it stopped on; none means the records and the pin now agree. */
export async function recoverPublication(
	projectDir: string,
	runId: string,
): Promise<StoppedFile[]> {
	const journal = await pendingPublication(projectDir, runId);
	if (journal !== undefined) return (await finishPublication(projectDir, journal)).stopped;
	await removePublication(projectDir, runId);
	return [];
}
