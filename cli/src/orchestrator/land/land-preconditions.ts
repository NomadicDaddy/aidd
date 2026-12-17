// What check and apply both establish before a landing: the held pin, the destination ref and tip,
// and that the reviewed head can land there (branch unmoved, destination an ancestor, no commit
// touching a staged-reference path).

import { type HeldRunPin, readHeldRuns, readLandings } from 'aidd-shared/runs/held-runs';

import { readHeldPinFile } from '../run/held-pin-file.ts';
import { describeRefusal, landingRefusal } from '../run/staged-reference-landing.ts';
import { checkedOutRef, commitOf, isAncestor, probeGit } from './land-git.ts';

export interface Destination {
	ref: string;
	tip: string;
}

/** The latest held pin for a run: its run ledger line, or the held pin file written before the
 * held write-back when that line was never written; undefined when there is neither. */
export async function findHeldPin(
	projectDir: string,
	runId: string,
): Promise<HeldRunPin | undefined> {
	const pins = await readHeldRuns(projectDir);
	return pins.filter((pin) => pin.runId === runId).at(-1) ?? readHeldPinFile(projectDir, runId);
}

/** Whether this pin's head was already landed through aidd land. */
export async function alreadyLanded(projectDir: string, pin: HeldRunPin): Promise<boolean> {
	const landings = await readLandings(projectDir);
	return landings.some((event) => event.runId === pin.runId && event.head === pin.head);
}

/** The checked-out branch and its tip, or why they can't be read. */
export async function readDestination(projectDir: string): Promise<Destination | string> {
	const ref = await checkedOutRef(projectDir);
	if (ref === undefined) return 'the project checkout has no branch checked out (detached HEAD)';
	const tip = await commitOf(projectDir, ref);
	return tip === undefined ? `${ref} could not be read` : { ref, tip };
}

async function branchMoved(projectDir: string, pin: HeldRunPin): Promise<string | undefined> {
	const tip = await commitOf(projectDir, `refs/heads/${pin.branch}`);
	if (tip === pin.head) return undefined;
	return `the branch moved after the review: ${pin.branch} is at ${tip ?? 'nothing'}, the reviewed head is ${pin.head}`;
}

/** Why this pin can't land on `dest`, or undefined when it can. The caller has already ruled out
 * a journal and a recorded landing. */
export async function landingBlock(
	projectDir: string,
	pin: HeldRunPin,
	dest: Destination,
): Promise<string | undefined> {
	if (dest.tip === pin.head) {
		return `${dest.ref} is at the held head, but not through aidd land; nothing recorded`;
	}
	const moved = await branchMoved(projectDir, pin);
	if (moved !== undefined) return moved;
	const ancestor = await isAncestor(projectDir, dest.tip, pin.head);
	if (ancestor === undefined)
		return `whether ${dest.ref} is an ancestor of ${pin.head} could not be read`;
	if (!ancestor) {
		return `${dest.ref} is no longer an ancestor of the held head; land refuses, and rebasing makes a new head that needs its own review`;
	}
	const refusal = await landingRefusal(projectDir, dest.tip, pin.head, pin.guarded);
	return refusal === undefined
		? undefined
		: `the landing is refused: ${describeRefusal(refusal)}`;
}

/** The commits `tip..head` would bring, one `<short> <subject>` line each. */
export async function landingCommits(
	projectDir: string,
	tip: string,
	head: string,
): Promise<string[]> {
	const result = await probeGit(projectDir, ['log', '--format=%h %s', `${tip}..${head}`]);
	if (result.code !== 0) return ['(the commit list could not be read)'];
	return result.stdout.split(/\r?\n/).filter((line) => line !== '');
}

/** The flags an apply takes, for the check to print. */
export function applyFlags(head: string, ref: string, tip: string): string {
	return `--apply --head ${head} --expect-ref ${ref}=${tip}`;
}
