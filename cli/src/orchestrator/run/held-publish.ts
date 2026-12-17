// Publishing a hold from a finished run: the run's `.aidd` changes, under the held write-back rule,
// and the pin, through one publication journal (held-publication.ts).

import { sha256OrAbsent } from 'aidd-shared/metadata/records/snapshot';

import type { HeldPin } from './worktree-evidence.ts';
import type {
	MetadataWriteBackFile,
	WorktreeMetadataSession,
} from './worktree-metadata-session.ts';

import {
	finishPublication,
	type PublicationFile,
	type PublicationJournal,
	type PublicationSeam,
	removePublication,
	writePublication,
} from './held-publication.ts';
import { heldRecordContent } from './held-record.ts';
import { readWriteBackFiles } from './worktree-metadata-session.ts';

/** How publishing stopped. `conflicted` and `failed` changed nothing; `pending` left a journal that
 * `aidd land` finishes, so the hold stands and its worktree stays locked. */
export type UnpublishedHold = { conflicted: string[] } | { failed: string } | { pending: string };

export type PublishResult = { applied: number } | UnpublishedHold;

function messageOf(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function publicationFile(
	{ canonical, content, path }: MetadataWriteBackFile,
	pin: HeldPin,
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
		if (paths.length === 0)
			return { applied: journal.files.filter(({ after }) => after !== 'absent').length };
		if (written > 0) return { pending: `${paths.join(', ')} changed while it was written` };
		await removePublication(projectDir, journal.pin.runId);
		return { conflicted: paths };
	} catch (err) {
		return { pending: messageOf(err) };
	}
}

/** Publish a hold: its records and its pin, both or, after a crash, whichever `aidd land` finishes. */
export async function publishHeldRun(input: {
	pin: HeldPin;
	projectDir: string;
	seam?: PublicationSeam | undefined;
	session: WorktreeMetadataSession;
	worktreeDir: string;
}): Promise<PublishResult> {
	const { pin, projectDir, seam, session, worktreeDir } = input;
	let journal: PublicationJournal;
	try {
		const delta = await readWriteBackFiles(projectDir, worktreeDir, session);
		if ('conflicted' in delta) return delta;
		const parkedAt = new Date().toISOString();
		const files = delta.files.map((file) => publicationFile(file, pin, parkedAt));
		journal = { files, pin };
		await writePublication(projectDir, journal);
	} catch (err) {
		return { failed: messageOf(err) };
	}
	return publishJournal(projectDir, journal, seam);
}
