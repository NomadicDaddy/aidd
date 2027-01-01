// Where the look list of held work is kept: one file for the held run and the exact commit it was
// made for, in the run's own evidence folder, which a cleanup of old reports keeps: held work may wait
// longer than a report is kept. Work that moved on has another file or none, so a
// list is never taken for one of another version.

import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { HeldRunPin } from './held-pin.ts';
import type { AiCoAuthor, RecordChange } from './look-types.ts';

import { writeFileAtomic } from '../lib/atomicWrite.ts';
import { metadataPath } from '../metadata/paths.ts';
import { readOptional } from '../metadata/records/snapshot.ts';
import { type LookList, parseLookList } from './look-list.ts';

/** What aidd keeps from the step: its list, or why there is none to show. */
export interface SavedLook {
	/** Read from the commits by aidd itself. Null when git could not read them. */
	aiCoAuthors: AiCoAuthor[] | null;
	base: string;
	head: string;
	heldRun: string;
	list?: LookList;
	madeAt: string;
	/** The run that handed the list back. */
	madeBy: string | undefined;
	/** Why the list can't be shown; missing when it can. */
	problems?: string[];
	/** What the work changed in the records, read by aidd from their own texts. */
	recordChanges: RecordChange[];
	/** The session whose points its answers belong to. */
	session?: string | undefined;
}

/** The file for this version of the held work. */
export function lookListPath(
	projectDir: string,
	{ head, runId }: Pick<HeldRunPin, 'head' | 'runId'>,
): string {
	return metadataPath(projectDir, 'reports', 'evidence', 'runs', runId, 'look', `${head}.json`);
}

/** What was saved for this version, or undefined when the step left nothing. A list in another form
 * than today's is as good as none, with that as the reason. A file saved before aidd compared the
 * records itself names no changes. */
export async function readLook(
	projectDir: string,
	pin: Pick<HeldRunPin, 'head' | 'runId'>,
): Promise<SavedLook | undefined> {
	const text = await readOptional(lookListPath(projectDir, pin));
	if (text === null) return undefined;
	const { list, ...saved } = JSON.parse(text.toString('utf8')) as Omit<
		SavedLook,
		'recordChanges'
	> &
		Partial<SavedLook>;
	const look = { ...saved, recordChanges: saved.recordChanges ?? [] };
	if (list === undefined) return look;
	const read = parseLookList(list);
	return read.kind === 'list'
		? { ...look, list: read.list }
		: { ...look, problems: read.problems };
}

/** Save what the step came to, in place of what an earlier try left for the same version. */
export async function writeLook(projectDir: string, look: SavedLook): Promise<string> {
	const path = lookListPath(projectDir, { head: look.head, runId: look.heldRun });
	await mkdir(dirname(path), { recursive: true });
	await writeFileAtomic(path, `${JSON.stringify(look, null, '\t')}\n`);
	return path;
}
