// The run working in a held worktree now, as the pin names it. Every function that writes the pin is
// called under the project's checkout lease.

import type { HeldRunPin, HoldOwner } from 'aidd-shared/runs/held-pin';

import { isProcessDefinitelyGone } from 'aidd-shared/lib/processLiveness';
import { readOwnStartId } from 'aidd-shared/metadata/feature-leases';

import { readHeldPinFile, writeHeldPinFile } from './held-pin-file.ts';
import { pendingPublication } from './held-publication.ts';

/** The run joined to the hold, unless its process is certainly gone. */
export async function liveOwner({ owner }: HeldRunPin): Promise<HoldOwner | undefined> {
	if (owner === undefined || (await isProcessDefinitelyGone(owner.pid, owner.startId)))
		return undefined;
	return owner;
}

/** This process, as the owner of a hold the run joins. */
export async function ownerFor(runId: string): Promise<HoldOwner> {
	const { pid } = process;
	const startId = await readOwnStartId(pid);
	return { pid, runId, ...(startId === undefined ? {} : { startId }) };
}

export function withoutOwner({ owner: _owner, ...pin }: HeldRunPin): HeldRunPin {
	return pin;
}

/** The hold's pin as it is now, while it still names the run that joined it as `joined`. */
export async function ownedPin(
	projectDir: string,
	joined: HeldRunPin,
): Promise<HeldRunPin | undefined> {
	const pin = await readHeldPinFile(projectDir, joined.runId);
	const owner = pin?.owner;
	if (owner === undefined) return undefined;
	const same = owner.runId === joined.owner?.runId && owner.pid === joined.owner.pid;
	return same ? pin : undefined;
}

/** Take the joined run's name off the pin. It never throws: an owner left behind stops counting
 * when its process ends. While a publication is cut short the pin stays as it is, because recovery
 * tells an unfinished journal from a finished one by the pin still being the old one. */
export async function leaveHold(projectDir: string, joined: HeldRunPin): Promise<void> {
	try {
		if ((await pendingPublication(projectDir, joined.runId)) !== undefined) return;
		const pin = await ownedPin(projectDir, joined);
		if (pin !== undefined) await writeHeldPinFile(projectDir, withoutOwner(pin));
	} catch (err) {
		console.warn(
			`[worktree] the held pin for ${joined.runId} still names this run: ${err instanceof Error ? err.message : String(err)}`,
		);
	}
}
