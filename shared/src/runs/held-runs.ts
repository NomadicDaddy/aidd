// Held runs, read from the canonical run ledger: a `--hold` run's ledger line carries
// `worktree: {mergeStatus: 'held', runId, branch, head, base, guarded, dir}`, the pin the reaper
// keeps, and `aidd land` lands when the run's pin file is gone. Landings are recorded in their own ledger, `.aidd/landings.jsonl`,
// so the run ledger's readers only ever see run summaries.

import { type FileHandle, mkdir, open, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { metadataPath } from '../metadata/paths.ts';
import { type HeldRunPin, isRecord, parseHeldPin } from './held-pin.ts';

export interface LandingEvent {
	/** The branch had the work already, so nothing moved: `previousTip` is where it stayed. */
	alreadyIn?: true;
	at: string;
	head: string;
	/** The pin that landed. Its file goes after cleanup, so this is what a later land knows it by. */
	pin?: HeldRunPin;
	previousTip: string;
	ref: string;
	runId: string;
}

function heldPinOf(entry: unknown): HeldRunPin | undefined {
	if (!isRecord(entry)) return undefined;
	const pin = entry['worktree'];
	return isRecord(pin) && pin['mergeStatus'] === 'held' ? parseHeldPin(pin) : undefined;
}

async function readJsonLines(path: string): Promise<unknown[]> {
	let text: string;
	try {
		text = await readFile(path, 'utf8');
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
		throw err;
	}
	const entries: unknown[] = [];
	for (const line of text.split(/\r?\n/)) {
		if (line.trim() === '') continue;
		try {
			entries.push(JSON.parse(line));
		} catch {
			// A torn or foreign line is skipped, as every ledger reader does.
		}
	}
	return entries;
}

/** Every held pin in the project's run ledger, oldest first. Throws when the ledger exists but
 * can't be read, so a caller that keeps worktrees on doubt can keep them. */
export async function readHeldRuns(projectDir: string): Promise<HeldRunPin[]> {
	const entries = await readJsonLines(metadataPath(projectDir, 'runs.jsonl'));
	return entries.map(heldPinOf).filter((pin): pin is HeldRunPin => pin !== undefined);
}

function landingOf(event: unknown): LandingEvent | undefined {
	if (!isRecord(event)) return undefined;
	const fields = ['at', 'head', 'previousTip', 'ref', 'runId'] as const;
	if (!fields.every((field) => typeof event[field] === 'string')) return undefined;
	const { pin: rawPin, ...landing } = event;
	const pin = parseHeldPin(rawPin);
	return { ...(landing as unknown as LandingEvent), ...(pin === undefined ? {} : { pin }) };
}

/** Every recorded landing, oldest first. */
export async function readLandings(projectDir: string): Promise<LandingEvent[]> {
	const entries = await readJsonLines(metadataPath(projectDir, 'landings.jsonl'));
	return entries.map(landingOf).filter((event): event is LandingEvent => event !== undefined);
}

// A torn last line (a write cut short) is finished with a newline first, so the new line never
// joins it and stays readable on its own.
async function tornTail(handle: FileHandle): Promise<string> {
	const { size } = await handle.stat();
	if (size === 0) return '';
	const last = Buffer.alloc(1);
	await handle.read(last, 0, 1, size - 1);
	return last[0] === 0x0a ? '' : '\n';
}

/** Append one landing as a whole, flushed line, then read it back: it throws unless a reader
 * now sees the landing, so a caller never cleans up after a landing nobody can find. */
export async function appendLanding(projectDir: string, event: LandingEvent): Promise<void> {
	const path = metadataPath(projectDir, 'landings.jsonl');
	await mkdir(dirname(path), { recursive: true });
	const handle = await open(path, 'a+');
	try {
		await handle.write(`${await tornTail(handle)}${JSON.stringify(event)}\n`);
		await handle.sync();
	} finally {
		await handle.close();
	}
	const landings = await readLandings(projectDir);
	if (!landings.some((seen) => seen.runId === event.runId && seen.head === event.head))
		throw new Error(`the landing line for ${event.runId} is not readable after writing it`);
}
