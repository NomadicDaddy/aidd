// What the web app asks about the hold a pipeline session works on. The session is named in the pin
// itself, so it is found from the git directory alone: in the pin file, or in the journal of a
// publication that was cut short before the pin was written.

import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { comparablePath } from '../lib/comparablePath.ts';
import { acquireCheckoutLease } from '../metadata/checkout-leases.ts';
import { aiddGitDir, readHeldPinFile, writeHeldPinFile } from './held-pin-file.ts';
import { type HeldRunPin, isRecord, parseHeldPin } from './held-pin.ts';
import { recoverPublication } from './held-publication.ts';
import { readLandings } from './held-runs.ts';

interface StoredPin {
	pin: HeldRunPin;
	project: unknown;
}

/** A session's hold. `ended` means no later step may join it, though the session is still going. */
export type SessionHold =
	{ kind: 'ended'; reason: string } | { kind: 'none' } | { kind: 'open'; pin: HeldRunPin };

/** What closing a session's hold came to. `busy` and `stopped` are to be tried again: another run
 * has the checkout, or a person has to settle an interrupted publication first. */
export type HoldClose = 'busy' | 'closed' | 'stopped';

function ignoreMissing(err: unknown): undefined {
	if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
	throw err;
}

async function readStored(path: string): Promise<StoredPin | undefined> {
	// A file landing or recovery removed since the folder was listed is simply gone.
	const text = await readFile(path, 'utf8').catch(ignoreMissing);
	if (text === undefined) return undefined;
	const value = JSON.parse(text) as unknown;
	if (!isRecord(value)) throw new Error(`${path} is not a held pin`);
	const pin = parseHeldPin(value['pin'] ?? value);
	if (pin === undefined) throw new Error(`${path} is not a whole held pin`);
	return { pin, project: value['project'] };
}

async function readFolder(dir: string): Promise<StoredPin[]> {
	const names = (await readdir(dir).catch(ignoreMissing)) ?? [];
	const stored: StoredPin[] = [];
	for (const name of names) {
		if (!name.endsWith('.json')) continue;
		const pin = await readStored(join(dir, name));
		if (pin !== undefined) stored.push(pin);
	}
	return stored;
}

// Every pin of the repository, pin files before journals. The journals are read first: one that
// finishes in between has written its pin file by then. It throws when anything there can't be
// read, so no caller takes a hold it couldn't read for one that isn't there.
async function storedPins(projectDir: string): Promise<StoredPin[]> {
	const dir = await aiddGitDir(projectDir);
	if (dir === undefined) {
		if (!existsSync(projectDir)) return [];
		throw new Error(`git could not name the git directory of ${projectDir}`);
	}
	const published = await readFolder(join(dir, 'publish'));
	return [...(await readFolder(join(dir, 'held'))), ...published];
}

/** Every held worktree of the repository, whichever of its checkouts made it. */
export async function heldWorktrees(projectDir: string): Promise<HeldRunPin[]> {
	return (await storedPins(projectDir)).map(({ pin }) => pin);
}

async function sessionPins(projectDir: string, sessionId: string): Promise<HeldRunPin[]> {
	const project = comparablePath(projectDir);
	return (await storedPins(projectDir))
		.filter((stored) => stored.project === project && stored.pin.session === sessionId)
		.map(({ pin }) => pin);
}

/** The pin of the hold this session is working on, or undefined when it has none. */
export async function sessionPin(
	projectDir: string,
	sessionId: string,
): Promise<HeldRunPin | undefined> {
	return (await sessionPins(projectDir, sessionId))[0];
}

/** The session's hold as it stands now. Nothing is locked: the run that joins checks it again. */
export async function readSessionHold(projectDir: string, sessionId: string): Promise<SessionHold> {
	const pin = await sessionPin(projectDir, sessionId);
	if (pin?.closedBy !== undefined) {
		const reason = `held run ${pin.runId} was closed by a person: ${pin.closedBy.reason}`;
		return { kind: 'ended', reason };
	}
	const landed = (await readLandings(projectDir)).find(
		(event) => event.pin?.session === sessionId,
	);
	if (landed !== undefined)
		return { kind: 'ended', reason: `held run ${landed.runId} has already landed` };
	return pin === undefined ? { kind: 'none' } : { kind: 'open', pin };
}

async function closeLeased(
	projectDir: string,
	sessionId: string,
	runIds: ReadonlySet<string>,
): Promise<HoldClose> {
	for (const runId of runIds) {
		if ((await recoverPublication(projectDir, runId)) !== undefined) return 'stopped';
		const pin = await readHeldPinFile(projectDir, runId);
		if (pin?.session !== sessionId) continue;
		const { session: _ended, ...closed } = pin;
		await writeHeldPinFile(projectDir, closed);
	}
	return 'closed';
}

/**
 * Close the hold of a session that has ended, so it can land: finish a publication that was cut
 * short, then take the session's name off the pin. Call it only once no run of the session is alive.
 */
export async function closeSessionHold(projectDir: string, sessionId: string): Promise<HoldClose> {
	const runIds = new Set((await sessionPins(projectDir, sessionId)).map(({ runId }) => runId));
	if (runIds.size === 0) return 'closed';
	const lease = await acquireCheckoutLease({
		executionDir: projectDir,
		pid: process.pid,
		runId: `close-hold-${crypto.randomUUID()}`,
	});
	if (!lease.acquired) return 'busy';
	try {
		return await closeLeased(projectDir, sessionId, runIds);
	} finally {
		await lease.release();
	}
}
