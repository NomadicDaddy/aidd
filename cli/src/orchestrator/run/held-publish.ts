// Publishing a hold from a finished run: the run's `.aidd` changes, under the held write-back rule,
// and the pin, through one publication journal (held-publication.ts).

import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import { metadataPath } from 'aidd-shared/metadata/paths';
import { readOptional, sha256OrAbsent } from 'aidd-shared/metadata/records/snapshot';
import { writeHeldPinFile } from 'aidd-shared/runs/held-pin-file';
import {
	finishPublication,
	type PublicationFile,
	type PublicationJournal,
	type PublicationSeam,
	removePublication,
	startPublication,
} from 'aidd-shared/runs/held-publication';
import { type RecordTexts, recordTextsWith } from 'aidd-shared/runs/held-record-texts';

import type {
	MetadataWriteBackFile,
	WorktreeMetadataSession,
} from './worktree-metadata-session.ts';

import { heldRecordContent, isParkedByHold, reparkedRecord } from './held-record.ts';
import { readWriteBackFiles } from './worktree-metadata-session.ts';

/** How publishing stopped. `conflicted` and `failed` changed nothing; `pending` left a journal that
 * `aidd land` finishes, so the hold stands and its worktree stays locked. */
export type UnpublishedHold = { conflicted: string[] } | { failed: string } | { pending: string };

/** `pin` is the one now on disk, with the id of the publication that wrote it. */
export type PublishResult = { applied: number; pin: HeldRunPin } | UnpublishedHold;

function messageOf(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function publicationFile(
	{ canonical, content, path }: MetadataWriteBackFile,
	pin: HeldRunPin,
	parkedAt: string,
): PublicationFile {
	const before = sha256OrAbsent(canonical);
	if (content === null) return { after: 'absent', before, path };
	const written = heldRecordContent({ canonical, content, path }, pin, parkedAt);
	return { after: sha256OrAbsent(written), before, content: written.toString('base64'), path };
}

// Once the journal is written the hold stands: whatever stops the rest, `aidd land` can finish it.
async function publishJournal(
	projectDir: string,
	journal: PublicationJournal,
	seam: PublicationSeam | undefined,
): Promise<PublishResult> {
	try {
		seam?.('journal');
		const { stopped, written } = await finishPublication(projectDir, journal, seam);
		const paths = stopped.map(({ path }) => path);
		if (paths.length === 0) {
			const applied = journal.files.filter(({ after }) => after !== 'absent').length;
			return { applied, pin: journal.pin };
		}
		if (written > 0) return { pending: `${paths.join(', ')} changed while it was written` };
		await removePublication(projectDir, journal.pin.runId);
		return { conflicted: paths };
	} catch (err) {
		return { pending: messageOf(err) };
	}
}

interface PublishInput {
	pin: HeldRunPin;
	projectDir: string;
	seam?: PublicationSeam | undefined;
	session: WorktreeMetadataSession;
	worktreeDir: string;
}

/** Publish a hold: its records and its pin, both or, after a crash, whichever `aidd land` finishes. */
export async function publishHeldRun(input: PublishInput): Promise<PublishResult> {
	const { pin, projectDir, seam, session, worktreeDir } = input;
	let journal: PublicationJournal;
	try {
		const delta = await readWriteBackFiles(projectDir, worktreeDir, session);
		if ('conflicted' in delta) return delta;
		const parkedAt = new Date().toISOString();
		const files = delta.files.map((file) => publicationFile(file, pin, parkedAt));
		const records = await recordTextsWith(projectDir, pin.runId, delta.files);
		journal = await startPublication(projectDir, pin, files, records);
	} catch (err) {
		return { failed: messageOf(err) };
	}
	return publishJournal(projectDir, journal, seam);
}

// The records earlier steps of the hold parked that this one left alone, naming the new head.
async function reparkedFiles(
	{ pin, projectDir, session }: PublishInput,
	changed: ReadonlySet<string>,
): Promise<PublicationFile[]> {
	const files: PublicationFile[] = [];
	for (const path of session.shown?.keys() ?? []) {
		if (changed.has(path)) continue;
		const canonical = await readOptional(metadataPath(projectDir, path));
		const content = reparkedRecord(path, canonical, pin);
		if (content === undefined) continue;
		const [before, after] = [sha256OrAbsent(canonical), sha256OrAbsent(content)];
		files.push({ after, before, content: content.toString('base64'), path });
	}
	return files;
}

// What a joined step changes, or why it may not be published.
async function joinedFiles(
	input: PublishInput,
	moved: boolean,
): Promise<
	| { conflicted: string[] }
	| { failed: string }
	| { files: PublicationFile[]; records: RecordTexts | undefined }
> {
	const { pin, projectDir, session, worktreeDir } = input;
	const delta = await readWriteBackFiles(projectDir, worktreeDir, session);
	if ('conflicted' in delta) return delta;
	const deleted = delta.files.filter(
		({ canonical, content, path }) =>
			content === null && isParkedByHold(path, canonical, pin.runId),
	);
	if (deleted.length > 0) {
		const paths = deleted.map(({ path }) => path).join(', ');
		return { failed: `the run deleted ${paths}, which this hold parked for review` };
	}
	const records = await recordTextsWith(projectDir, pin.runId, delta.files);
	const parkedAt = new Date().toISOString();
	const files = delta.files.map((file) => publicationFile(file, pin, parkedAt));
	const changed = new Set(files.map(({ path }) => path));
	const reparked = moved ? await reparkedFiles(input, changed) : [];
	return { files: [...files, ...reparked], records };
}

/** Publish what a joined run added to its hold. With no new commit and no record change there is
 * nothing to publish: the pin keeps its head and only notes the evidence just copied. */
export async function publishJoinedRun(
	input: { previousHead: string } & PublishInput,
): Promise<'unchanged' | PublishResult> {
	const { pin, previousHead, projectDir, seam } = input;
	let journal: PublicationJournal;
	try {
		const moved = pin.head !== previousHead;
		const result = await joinedFiles(input, moved);
		if (!('files' in result)) return result;
		if (!moved && result.files.length === 0) {
			await writeHeldPinFile(projectDir, pin);
			return 'unchanged';
		}
		journal = await startPublication(projectDir, pin, result.files, result.records);
	} catch (err) {
		return { failed: messageOf(err) };
	}
	return publishJournal(projectDir, journal, seam);
}
