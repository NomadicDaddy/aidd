// Opening an ended hold to one more pipeline session, so a run can go on in the same copy with the
// points a person sent back. Only the pin changes: it names the new session, whose steps then join
// the hold as any later step does, and gains one round. The session's end takes its name off again
// (`closeSessionHold`), also when no run of it ever started. A run that starts after that finds the
// hold open to nobody and refuses to join.

import type { OpenRefusal } from './look-types.ts';

import { gitOutput } from '../lib/gitOutput.ts';
import { isProcessDefinitelyGone } from '../lib/processLiveness.ts';
import { acquireCheckoutLease } from '../metadata/checkout-leases.ts';
import { isAtHead, sourceChanges } from './held-branch.ts';
import { readHeldPinFile, writeHeldPinFile } from './held-pin-file.ts';
import { type HeldRunPin } from './held-pin.ts';
import { recoverPublication } from './held-publication.ts';
import { readLandings } from './held-runs.ts';
import { journalPath, readJournal } from './land-journal.ts';

export interface OpenRequest {
	/** The version the person looked at. */
	head: string;
	projectDir: string;
	/** The held run. */
	runId: string;
	/** The one session that may join. */
	sessionId: string;
}

export type HoldOpening = { detail: string; refusal: OpenRefusal } | { pin: HeldRunPin };

function refuse(refusal: OpenRefusal, detail: string): HoldOpening {
	return { detail, refusal };
}

// A landing that has begun decides what becomes of the work, whether or not it got far.
async function landingRefusal({
	projectDir,
	runId,
}: OpenRequest): Promise<HoldOpening | undefined> {
	if ((await readLandings(projectDir)).some((event) => event.runId === runId))
		return refuse('landed', `held run ${runId} has already landed`);
	const path = await journalPath(projectDir, runId);
	if (path === undefined) return refuse('failed', 'the git directory could not be found');
	return (await readJournal(path)) === 'absent'
		? undefined
		: refuse('landed', `a landing of held run ${runId} has started`);
}

async function ownerRefusal({ owner }: HeldRunPin): Promise<HoldOpening | undefined> {
	if (owner === undefined || (await isProcessDefinitelyGone(owner.pid, owner.startId)))
		return undefined;
	return refuse('busy', `run ${owner.runId} is working in it`);
}

function sessionRefusal({ closedBy, session }: HeldRunPin): HoldOpening | undefined {
	if (closedBy !== undefined)
		return refuse('session-open', `a person closed its session: ${closedBy.reason}`);
	return session === undefined
		? undefined
		: refuse('session-open', `it is open to session ${session}`);
}

// The held commit says nothing of files a run never committed, so the copy itself is asked.
async function copyRefusal(pin: HeldRunPin, shown: string): Promise<HoldOpening | undefined> {
	const { dir, head } = pin;
	if (head !== shown) return refuse('work-moved', `it is held at ${head}, not ${shown}`);
	const status = await gitOutput(dir, ['status', '--porcelain=v1', '--untracked-files=normal']);
	if (status === undefined) return refuse('failed', `${dir} could not be read`);
	const changes = sourceChanges(status).map((line) => line.slice(3));
	if (changes.length > 0) return refuse('unsaved', changes.join(', '));
	return (await isAtHead(pin))
		? undefined
		: refuse('work-moved', `${dir} is no longer at the held ${head}`);
}

async function settledPin({ projectDir, runId }: OpenRequest): Promise<HeldRunPin | undefined> {
	if ((await recoverPublication(projectDir, runId)) !== undefined) return undefined;
	const pin = await readHeldPinFile(projectDir, runId);
	if (pin === undefined) throw new Error(`held run ${runId} has no pin`);
	return pin;
}

async function pinRefusal(pin: HeldRunPin, shown: string): Promise<HoldOpening | undefined> {
	return sessionRefusal(pin) ?? (await ownerRefusal(pin)) ?? copyRefusal(pin, shown);
}

async function openLeased(request: OpenRequest): Promise<HoldOpening> {
	const { head, projectDir, runId, sessionId: session } = request;
	const landing = await landingRefusal(request);
	if (landing !== undefined) return landing;
	const pin = await settledPin(request);
	if (pin === undefined)
		return refuse('unfinished-publication', `saving held run ${runId} was cut short`);
	const refusal = await pinRefusal(pin, head);
	if (refusal !== undefined) return refusal;
	const { owner: _gone, rounds = [], ...rest } = pin;
	const round = { at: new Date().toISOString(), head, session };
	const opened = { ...rest, rounds: [...rounds, round], session };
	await writeHeldPinFile(projectDir, opened);
	return { pin: opened };
}

/**
 * Open ended held work to one new session, under the project's checkout lease, which a landing takes
 * too: of two that press at once, exactly one wins.
 * @param request - The hold, the version the person looked at and the session.
 * @returns The pin as it now stands, or why nothing changed.
 */
export async function openHoldTo(request: OpenRequest): Promise<HoldOpening> {
	const lease = await acquireCheckoutLease({
		executionDir: request.projectDir,
		pid: process.pid,
		runId: `open-hold-${crypto.randomUUID()}`,
	});
	if (!lease.acquired) return refuse('busy', lease.reason ?? 'another run has the checkout');
	try {
		return await openLeased(request);
	} finally {
		await lease.release();
	}
}
