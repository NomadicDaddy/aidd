// Publishing a held run in one recoverable step. The run's record changes and its pin must agree:
// a record parked at one head while the pin names another would let `aidd land` land the wrong
// commit. So the whole change is first written to a journal at
// `<git common dir>/aidd/publish/<runId>.json`: the new pin, and for each canonical `.aidd` file its
// hash before, its hash after and the new bytes. Then the files are written, the pin moves, and the
// journal goes. A publication cut short is always rolled forward from its journal, never back.
//
// Rolling forward writes a file only while it is still at its "before" hash. A file at neither hash
// was edited by someone else: nothing more is written, and a person settles it with
// `aidd land --settle`. Every caller holds the project's checkout lease, and rolling forward also
// holds the metadata write claim, so no panel edit, run or `aidd records` apply writes in between.
// An editor or agent that saves a file directly takes neither: a save that lands in the moment
// between a file's hash check and its rename is lost.
//
// Each publication has its own id, in the journal and in the pin it writes. The pin moves last, so a
// pin carrying the journal's id means every file was written, whatever else the pin says.

import { rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import { pruneEmptyParents } from '../lib/pruneEmptyParents.ts';
import { withMetadataWriteClaim } from '../metadata/metadata-write-claim.ts';
import { metadataPath } from '../metadata/paths.ts';
import { readOptional, sha256OrAbsent } from '../metadata/records/snapshot.ts';
import {
	aiddGitDir,
	parseCheckoutFile,
	readHeldPinFile,
	removeTempOf,
	writeCheckoutFile,
	writeHeldPinFile,
	writeWhole,
} from './held-pin-file.ts';
import { type HeldRunPin, parseHeldPin } from './held-pin.ts';
import { type RecordTexts, textOf, writeRecordTexts } from './held-record-texts.ts';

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
	/** The run's record texts, this publication's included; missing when it changes no record. */
	records?: RecordTexts;
}

/** A file rolling forward stopped on: its state now is neither the journal's before nor after. */
export interface StoppedFile {
	now: string;
	path: string;
}

/** A publication rolling forward can't finish: the head it publishes, and the files it stopped on. */
export interface UnfinishedPublication {
	head: string;
	stopped: StoppedFile[];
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
	if (typeof path !== 'string' || !isMetadataPath(path)) return false;
	return hasItsContent(value as PublicationFile);
}

// Whether the journal holds what it says it will write: content that hashes to `after`, or none for
// a file it deletes or one a person kept as it was.
function hasItsContent({ after, before, content }: PublicationFile): boolean {
	if (content === undefined) return after === 'absent' || after === before;
	return sha256OrAbsent(Buffer.from(content, 'base64')) === after;
}

function recordTextsOf({ records }: Record<string, unknown>): Pick<PublicationJournal, 'records'> {
	return records === undefined ? {} : { records: records as RecordTexts };
}

function parsePublication(value: unknown): PublicationJournal | undefined {
	if (typeof value !== 'object' || value === null) return undefined;
	const { files, pin: rawPin } = value as Record<string, unknown>;
	const pin = parseHeldPin(rawPin);
	if (pin?.publication === undefined || !Array.isArray(files)) return undefined;
	if (!files.every(isPublicationFile)) return undefined;
	return { files, pin, ...recordTextsOf(value as Record<string, unknown>) };
}

/** The run's publication journal, or undefined when there is none. Throws when one exists but is
 * not a whole journal for this run and checkout, so a caller never mistakes it for absent. */
async function readPublication(
	projectDir: string,
	runId: string,
): Promise<PublicationJournal | undefined> {
	const path = await publicationPath(projectDir, runId);
	const text = await readOptional(path);
	if (text === null) return undefined;
	const journal = parsePublication(parseCheckoutFile(path, projectDir, text.toString('utf8')));
	if (journal?.pin.runId !== runId)
		throw new Error(`the publication journal ${path} is not a whole one for ${runId}`);
	return journal;
}

export async function writePublication(
	projectDir: string,
	journal: PublicationJournal,
): Promise<void> {
	await writeCheckoutFile(
		await publicationPath(projectDir, journal.pin.runId),
		projectDir,
		journal,
	);
}

/** Journal a new publication of `files`, `pin` and the run's record texts. Nothing else is written
 * yet. */
export async function startPublication(
	projectDir: string,
	pin: HeldRunPin,
	files: PublicationFile[],
	records?: RecordTexts,
): Promise<PublicationJournal> {
	const journal: PublicationJournal = {
		files,
		pin: { ...pin, publication: crypto.randomUUID() },
		...(records === undefined ? {} : { records }),
	};
	await writePublication(projectDir, journal);
	return journal;
}

export async function removePublication(projectDir: string, runId: string): Promise<void> {
	await rm(await publicationPath(projectDir, runId), { force: true });
}

// Once the pin carries the journal's id those files may change freely, and only the journal is left
// to remove.
async function isPublished(projectDir: string, pin: HeldRunPin): Promise<boolean> {
	return (await readHeldPinFile(projectDir, pin.runId))?.publication === pin.publication;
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

// Settled by a person: the file stays in the state they chose, a removal included.
function isKept({ after, before, content }: PublicationFile): boolean {
	return content === undefined && after === before;
}

// A record a person kept as it was has their text, not the run's.
async function publishRecordTexts(
	projectDir: string,
	{ files, pin, records }: PublicationJournal,
): Promise<void> {
	if (records === undefined) return;
	const texts = { ...records };
	for (const { path } of files.filter(isKept)) {
		const text = texts[path];
		if (text === undefined) continue;
		const kept = await readOptional(metadataPath(projectDir, path));
		texts[path] = { ...text, after: textOf(kept) };
	}
	await writeRecordTexts(projectDir, pin.runId, texts);
}

// A crash while a file was written leaves its temp file. Rewriting the file reuses it; a file a
// person kept instead would leave it behind, to be seeded into later worktrees.
async function removeTemps(projectDir: string, { files }: PublicationJournal): Promise<void> {
	for (const { path } of files) {
		await removeTempOf(metadataPath(projectDir, path));
		await pruneEmptyParents(metadataPath(projectDir), path);
	}
}

// The hold is complete once the pin moved. A journal that can't be removed is dropped by the next
// recovery, so it doesn't undo that.
async function dropFinishedJournal(projectDir: string, runId: string): Promise<void> {
	try {
		await removePublication(projectDir, runId);
	} catch (err) {
		console.warn(
			`[worktree] the finished publication journal for ${runId} could not be removed: ${err instanceof Error ? err.message : String(err)}`,
		);
	}
}

/**
 * Roll a publication forward: write each file still at its "before" hash, then the record texts, move
 * the pin, remove the journal.
 * @returns The files it stopped on, and how many it had written by then. When any file is already
 * someone else's at the start, it writes nothing.
 */
export function finishPublication(
	projectDir: string,
	journal: PublicationJournal,
	seam?: PublicationSeam,
): Promise<{ stopped: StoppedFile[]; written: number }> {
	return withMetadataWriteClaim(projectDir, () => rollForward(projectDir, journal, seam));
}

async function rollForward(
	projectDir: string,
	journal: PublicationJournal,
	seam: PublicationSeam | undefined,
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
	await removeTemps(projectDir, journal);
	await publishRecordTexts(projectDir, journal);
	await writeHeldPinFile(projectDir, journal.pin);
	seam?.('pin');
	await dropFinishedJournal(projectDir, journal.pin.runId);
	return { stopped: [], written };
}

/** Finish the run's publication if one was cut short, and drop a journal whose work is done.
 * Returns undefined when the records and the pin now agree, or why they can't yet. */
export async function recoverPublication(
	projectDir: string,
	runId: string,
): Promise<undefined | UnfinishedPublication> {
	const journal = await pendingPublication(projectDir, runId);
	if (journal === undefined) {
		await removePublication(projectDir, runId);
		return undefined;
	}
	const { stopped } = await finishPublication(projectDir, journal);
	return stopped.length === 0 ? undefined : { head: journal.pin.head, stopped };
}
