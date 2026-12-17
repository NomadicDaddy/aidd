// The landing journal: one file per landing at `<git common dir>/aidd/land/<runId>.json`, inside
// the git directory so it never dirties the checkout. It is written (temp file, flushed, renamed)
// before the checkout changes, and ties whatever state git is in afterwards to this landing.
// Its phase is a hint only: recovery decides from git state (land-state.ts).

import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

import { probeGit } from './land-git.ts';

export type LandPhase = 'landed' | 'prepared' | 'ref-updated' | 'tree-updated';

export interface LandJournal {
	head: string;
	headTree: string;
	phase: LandPhase;
	previousTip: string;
	previousTree: string;
	ref: string;
	runId: string;
	startedAt: string;
}

const PHASES: ReadonlySet<string> = new Set(['landed', 'prepared', 'ref-updated', 'tree-updated']);
const FIELDS = ['head', 'headTree', 'previousTip', 'previousTree', 'ref', 'runId', 'startedAt'];

/** The journal's path for a run, or undefined when the git directory can't be found. */
export async function journalPath(projectDir: string, runId: string): Promise<string | undefined> {
	const result = await probeGit(projectDir, ['rev-parse', '--git-common-dir']);
	if (result.code !== 0) return undefined;
	const common = result.stdout.trim();
	const dir = isAbsolute(common) ? common : resolve(projectDir, common);
	return join(dir, 'aidd', 'land', `${runId}.json`);
}

function parseJournal(value: unknown): LandJournal | undefined {
	if (typeof value !== 'object' || value === null) return undefined;
	const record = value as Record<string, unknown>;
	if (!FIELDS.every((field) => typeof record[field] === 'string')) return undefined;
	if (typeof record['phase'] !== 'string' || !PHASES.has(record['phase'])) return undefined;
	return record as unknown as LandJournal;
}

/** The journal, `absent`, or `unreadable` (a journal that exists but won't parse is never read as
 * absent: that would start a fresh landing over an interrupted one). */
export async function readJournal(path: string): Promise<'absent' | 'unreadable' | LandJournal> {
	let text: string;
	try {
		text = await readFile(path, 'utf8');
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'unreadable';
	}
	try {
		return parseJournal(JSON.parse(text)) ?? 'unreadable';
	} catch {
		return 'unreadable';
	}
}

/** Write the journal whole: a flushed temp file renamed over the old one. */
export async function writeJournal(path: string, journal: LandJournal): Promise<void> {
	await mkdir(join(path, '..'), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	const handle = await open(temp, 'w');
	try {
		await handle.writeFile(`${JSON.stringify(journal, null, '\t')}\n`);
		await handle.sync();
	} finally {
		await handle.close();
	}
	await rename(temp, path);
}

/** Record the next phase. */
export function advanceJournal(
	path: string,
	journal: LandJournal,
	phase: LandPhase,
): Promise<void> {
	journal.phase = phase;
	return writeJournal(path, journal);
}

export async function removeJournal(path: string): Promise<void> {
	await rm(path, { force: true });
}
