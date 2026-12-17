// A hold a pipeline session is still working on. Landing waits for the session to end, since a later
// step would add commits nobody reviewed. When the session won't come back, a person closes the hold
// with `aidd land --close-session`: the pin is marked rather than cleared, so a session that does
// come back finds its hold closed.

import type { HeldRunPin } from 'aidd-shared/runs/held-pin';
import type { LandingEvent } from 'aidd-shared/runs/held-runs';

import type { LandReport } from './land-check.ts';

import { writeHeldPinFile } from '../run/held-pin-file.ts';
import { recoverPublication } from '../run/held-publication.ts';
import { refuse, withLandLease } from './land-lease.ts';
import { findHeldPin, landingOf, noHeldRun, ownerBlock } from './land-preconditions.ts';

/** What the landing line records of how the hold got here: files kept in a settle, and why a person
 * closed its session. */
export function landingDetail({
	closedBy,
	settled,
}: HeldRunPin): Pick<LandingEvent, 'closedBy' | 'settled'> {
	return {
		...(closedBy === undefined ? {} : { closedBy }),
		...(settled === undefined ? {} : { settled }),
	};
}

export interface CloseSessionInput {
	projectDir: string;
	reason: string;
	runId: string;
	sessionId: string;
}

// Why this pin's session can't be closed by that id, or undefined when it can.
async function closeBlock(pin: HeldRunPin, sessionId: string): Promise<string | undefined> {
	if (pin.session !== sessionId)
		return `held run ${pin.runId} is open to session ${pin.session ?? 'none'}, not ${sessionId}`;
	if (pin.closedBy !== undefined)
		return `session ${sessionId} was already closed: ${pin.closedBy.reason}`;
	return ownerBlock(pin);
}

async function closeLeased(input: CloseSessionInput): Promise<LandReport> {
	const { projectDir, reason, runId, sessionId } = input;
	if ((await landingOf(projectDir, runId)) !== undefined)
		return refuse(`held run ${runId} has already landed; nothing changed`);
	if ((await recoverPublication(projectDir, runId)).length > 0) {
		return refuse(
			`publishing held run ${runId} was cut short and can't be finished; its session stays open`,
			'run the check for the command that settles it, then close the session',
		);
	}
	const pin = await findHeldPin(projectDir, runId);
	if (pin === undefined) return refuse(noHeldRun(projectDir, runId));
	const block = await closeBlock(pin, sessionId);
	if (block !== undefined) return refuse(block, 'nothing changed');
	const closedBy = { at: new Date().toISOString(), reason };
	await writeHeldPinFile(projectDir, { ...pin, closedBy });
	return {
		lines: [
			`closed session ${sessionId} on held run ${runId}: ${reason}`,
			'next: run the check again',
		],
		ok: true,
	};
}

/** Mark the hold's session closed, so the hold can land and nothing joins it again. */
export function closeSession(input: CloseSessionInput): Promise<LandReport> {
	return withLandLease(input.projectDir, input.runId, () => closeLeased(input));
}
