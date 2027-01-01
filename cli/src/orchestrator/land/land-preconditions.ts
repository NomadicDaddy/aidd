// What check and apply both establish before a landing: the held pin, the destination ref and tip,
// and that the reviewed head can land there (branch unmoved, destination an ancestor, no commit
// touching a staged-reference path).

import type { HeldRunPin } from 'aidd-shared/runs/held-pin';
import type { LandRefusal } from 'aidd-shared/runs/land-report';

import { readHeldPinFile } from 'aidd-shared/runs/held-pin-file';
import { type LandingEvent, readHeldRuns, readLandings } from 'aidd-shared/runs/held-runs';
import {
	checkedOutRef,
	commitOf,
	isAncestor,
	probeGit,
	statusLines,
} from 'aidd-shared/runs/land-git';

import { liveOwner } from '../run/hold-owner.ts';
import { describeRefusal, landingRefusal } from '../run/staged-reference-landing.ts';

/** What stands against a landing. */
export interface LandingBlock {
	line: string;
	refusal?: LandRefusal;
}

export interface Destination {
	ref: string;
	tip: string;
}

/** The held pin for a run: its pin file, which is the authority, or the latest run ledger line when
 * there is no file. Once the hold has landed, it is the pin that landed: the file is gone by then, a
 * recovered hold's ledger line never said `held`, and one from before its last publication may name
 * an older head. Undefined when there is no pin. */
export async function findHeldPin(
	projectDir: string,
	runId: string,
): Promise<HeldRunPin | undefined> {
	const landing = await landingOf(projectDir, runId);
	if (landing?.pin !== undefined) return landing.pin;
	const pin =
		(await readHeldPinFile(projectDir, runId)) ??
		(await readHeldRuns(projectDir)).filter((held) => held.runId === runId).at(-1);
	return pin === undefined || landing === undefined ? pin : { ...pin, head: landing.head };
}

/** The hold's landing through aidd land, at whatever head it landed, or undefined. */
export async function landingOf(
	projectDir: string,
	runId: string,
): Promise<LandingEvent | undefined> {
	return (await readLandings(projectDir)).find((event) => event.runId === runId);
}

export function noHeldRun(projectDir: string, runId: string): string {
	return `no held run ${runId} in ${projectDir}'s run ledger or held pin files`;
}

/** The checked-out branch and its tip, or why they can't be read. */
export async function readDestination(projectDir: string): Promise<Destination | string> {
	const ref = await checkedOutRef(projectDir);
	if (ref === undefined) return 'the project checkout has no branch checked out (detached HEAD)';
	const tip = await commitOf(projectDir, ref);
	return tip === undefined ? `${ref} could not be read` : { ref, tip };
}

/** That the run's branch is no longer at the held head, or undefined when it is. */
export async function branchMoved(
	projectDir: string,
	pin: HeldRunPin,
): Promise<string | undefined> {
	const tip = await commitOf(projectDir, `refs/heads/${pin.branch}`);
	if (tip === pin.head) return undefined;
	return `the branch moved after the review: ${pin.branch} is at ${tip ?? 'nothing'}, the reviewed head is ${pin.head}`;
}

/** The run still working in the held worktree, as a refusal. */
export async function ownerBlock(pin: HeldRunPin): Promise<string | undefined> {
	const owner = await liveOwner(pin);
	return owner === undefined ? undefined : `run ${owner.runId} is working in the held worktree`;
}

/** Why the hold may still change, or undefined when nothing more can join it. */
export async function openSessionBlock(pin: HeldRunPin): Promise<string | undefined> {
	const owned = await ownerBlock(pin);
	if (owned !== undefined) return owned;
	if (pin.session === undefined || pin.closedBy !== undefined) return undefined;
	return `pipeline session ${pin.session} may still add to this hold; land it when the session ends, or, if it won't come back, close it with: --close-session ${pin.session} --reason "<why>"`;
}

// What to do about a checkout that contains the held head, when that doesn't close the hold: the
// checked-out branch isn't the one it was meant for, or the hold doesn't say which one is.
function containedHint({ target }: HeldRunPin): string {
	return target === undefined
		? 'the hold does not record the branch it was meant for; if its work is in that one, name it: --already-in refs/heads/<branch>'
		: `the hold was meant for ${target}, which does not contain it`;
}

// Why the head doesn't build on the destination, or undefined when it does.
async function apartBlock(
	projectDir: string,
	pin: HeldRunPin,
	dest: Destination,
): Promise<LandingBlock | undefined> {
	const ancestor = await isAncestor(projectDir, dest.tip, pin.head);
	if (ancestor === undefined)
		return { line: `whether ${dest.ref} is an ancestor of ${pin.head} could not be read` };
	if (ancestor) return undefined;
	const line = (await isAncestor(projectDir, pin.head, dest.tip))
		? `${dest.ref} already contains the held head, but ${containedHint(pin)}`
		: `${dest.ref} is no longer an ancestor of the held head; land refuses, and rebasing makes a new head that needs its own review`;
	return { line, refusal: 'project-moved' };
}

/** Why this pin can't land on `dest`, or undefined when it can. The caller has already ruled out
 * a journal and a recorded landing. */
export async function landingBlock(
	projectDir: string,
	pin: HeldRunPin,
	dest: Destination,
): Promise<LandingBlock | undefined> {
	const open = await openSessionBlock(pin);
	if (open !== undefined) return { line: open, refusal: 'session-open' };
	if (dest.tip === pin.head) {
		return {
			line: `${dest.ref} is at the held head, but not through aidd land; nothing recorded. ${containedHint(pin)}`,
		};
	}
	const moved = await branchMoved(projectDir, pin);
	if (moved !== undefined) return { line: moved, refusal: 'work-moved' };
	const apart = await apartBlock(projectDir, pin, dest);
	if (apart !== undefined) return apart;
	const refusal = await landingRefusal(projectDir, dest.tip, pin.head, pin.guarded);
	return refusal === undefined
		? undefined
		: { line: `the landing is refused: ${describeRefusal(refusal)}` };
}

/** Where an apply lands: the destination the check named, still there and clean, or why not. */
export async function checkedDestination(
	projectDir: string,
	pin: HeldRunPin,
	checked: Destination,
): Promise<Destination | LandingBlock> {
	const status = await statusLines(projectDir);
	if (status === undefined) return { line: 'the project checkout status could not be read' };
	if (status.length > 0)
		return {
			line: `the project checkout is dirty (${status.length} change(s))`,
			refusal: 'checkout-dirty',
		};
	const dest = await readDestination(projectDir);
	if (typeof dest === 'string') return { line: dest, refusal: 'detached' };
	if (dest.ref !== checked.ref || dest.tip !== checked.tip) {
		return {
			line: `the destination is ${dest.ref} at ${dest.tip}, not the checked ${checked.ref}=${checked.tip}; run the check again`,
			refusal: 'project-moved',
		};
	}
	return (await landingBlock(projectDir, pin, dest)) ?? dest;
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
