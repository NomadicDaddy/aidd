// The texts of the project's records as they stood before a held run changed them, and as it left
// them. Kept beside the run's look list, so that what a person compares is the records' own text and
// never an agent's account of it. Each held step adds what it changes: the first text from before
// stays, and the last text from after counts. They are part of its publication (held-publication.ts), so
// texts of a step that published nothing are never kept.

import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { writeFileAtomic } from '../lib/atomicWrite.ts';
import { metadataPath } from '../metadata/paths.ts';

/** One record file; null where there was none, or where the run removed it. */
export interface RecordText {
	after: null | string;
	before: null | string;
}

/** By path, relative to `.aidd`. */
export type RecordTexts = Record<string, RecordText>;

/** A record file a held step hands over, with the content it replaces. */
interface HandedOver {
	canonical: Buffer | null;
	content: Buffer | null;
	path: string;
}

const RECORD_FILE = /^(?:features\/[^/]+\/feature|roadmap)\.json$/;

function textsPath(projectDir: string, runId: string): string {
	return metadataPath(projectDir, 'reports', 'evidence', 'runs', runId, 'look', 'records.json');
}

/** A record file's text, null where there is none. */
export function textOf(content: Buffer | null): null | string {
	return content === null ? null : content.toString('utf8');
}

/** The record texts kept for a held run; empty when it changed none. */
export async function readRecordTexts(projectDir: string, runId: string): Promise<RecordTexts> {
	try {
		return JSON.parse(await readFile(textsPath(projectDir, runId), 'utf8')) as RecordTexts;
	} catch (err) {
		if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return {};
		throw err;
	}
}

/** The run's texts with those of the records among `files` added, or undefined when none is a record.
 * Writes nothing: they count only once the files are published. */
export async function recordTextsWith(
	projectDir: string,
	runId: string,
	files: readonly HandedOver[],
): Promise<RecordTexts | undefined> {
	const records = files.filter(({ path }) => RECORD_FILE.test(path));
	if (records.length === 0) return undefined;
	const texts = await readRecordTexts(projectDir, runId);
	for (const { canonical, content, path } of records) {
		const { before } = texts[path] ?? { before: textOf(canonical) };
		texts[path] = { after: textOf(content), before };
	}
	return texts;
}

export async function writeRecordTexts(
	projectDir: string,
	runId: string,
	texts: RecordTexts,
): Promise<void> {
	const path = textsPath(projectDir, runId);
	await mkdir(dirname(path), { recursive: true });
	await writeFileAtomic(path, `${JSON.stringify(texts, null, '\t')}\n`);
}
