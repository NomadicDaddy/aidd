// Held runs, read from the canonical run ledger: a `--hold` run's ledger line carries
// `worktree: {mergeStatus: 'held', runId, branch, head, base, guarded, dir}`, the pin the reaper
// keeps and `aidd land` lands. Landings are recorded in their own ledger, `.aidd/landings.jsonl`,
// so the run ledger's readers only ever see run summaries.

import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { metadataPath } from '../metadata/paths.ts';

export interface HeldRunPin {
	base: string;
	branch: string;
	dir: string;
	guarded: string[];
	head: string;
	runId: string;
}

export interface LandingEvent {
	at: string;
	head: string;
	previousTip: string;
	ref: string;
	runId: string;
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function heldPinOf(entry: unknown): HeldRunPin | undefined {
	if (!isRecord(entry)) return undefined;
	const pin = entry['worktree'];
	if (!isRecord(pin)) return undefined;
	if (pin['mergeStatus'] !== 'held' || !isStringArray(pin['guarded'])) return undefined;
	const fields = ['base', 'branch', 'dir', 'head', 'runId'] as const;
	if (!fields.every((field) => typeof pin[field] === 'string')) return undefined;
	const { base, branch, dir, guarded, head, runId } = pin as unknown as HeldRunPin;
	return { base, branch, dir, guarded, head, runId };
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
	return fields.every((field) => typeof event[field] === 'string')
		? (event as unknown as LandingEvent)
		: undefined;
}

/** Every recorded landing, oldest first. */
export async function readLandings(projectDir: string): Promise<LandingEvent[]> {
	const entries = await readJsonLines(metadataPath(projectDir, 'landings.jsonl'));
	return entries.map(landingOf).filter((event): event is LandingEvent => event !== undefined);
}

/** Append one landing as a single whole line. */
export async function appendLanding(projectDir: string, event: LandingEvent): Promise<void> {
	const path = metadataPath(projectDir, 'landings.jsonl');
	await mkdir(dirname(path), { recursive: true });
	await appendFile(path, `${JSON.stringify(event)}\n`);
}
