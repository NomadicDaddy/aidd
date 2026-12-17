// `aidd land --apply`: one checked transaction under the checkout lease (plan r4 section 2, r5).
// Finish an interrupted publication, read the pin again, recheck, journal `prepared`, `read-tree -m
// -u <tip> <head>`, journal `tree-updated`, a tip-checked `update-ref` of the journal's ref alone
// that counts only in the full landed state, journal `ref-updated`, one readable landing line, journal
// `landed`, clean-only cleanup, then the journal and pin file go. A journal found at the start is
// recovered only from the three known states (land-state.ts); anything else is refused and kept.

import type { HeldRunPin } from 'aidd-shared/runs/held-runs';

import { appendLanding } from 'aidd-shared/runs/held-runs';

import type { LandReport } from './land-check.ts';
import type { Destination } from './land-preconditions.ts';

import { removeHeldPinFile } from '../run/held-pin-file.ts';
import { recoverPublication } from '../run/held-publication.ts';
import { cleanUpLanding } from './land-cleanup.ts';
import { changeGit, commitOf, statusLines, treeOf } from './land-git.ts';
import {
	advanceJournal,
	journalPath,
	type LandJournal,
	readJournal,
	removeJournal,
	writeJournal,
} from './land-journal.ts';
import { refuse, withLandLease } from './land-lease.ts';
import {
	findHeldPin,
	landingBlock,
	landingOf,
	noHeldRun,
	readDestination,
} from './land-preconditions.ts';
import { describeStopped } from './land-settle.ts';
import { classifyLandState, describeLandFacts, readLandFacts } from './land-state.ts';

/** Called after each journal phase is recorded, and as `ref-ready` just before the ref write; tests
 * throw from it to interrupt a landing, or change the checkout there. */
export type LandSeam = (phase: 'landed' | 'ref-ready' | 'ref-updated' | 'tree-updated') => void;

export interface LandApplyInput {
	expectHead: string;
	expectRef: Destination;
	projectDir: string;
	runId: string;
	seam?: LandSeam;
}

/** The request with the pin read under the lease. */
interface PinnedInput extends LandApplyInput {
	pin: HeldRunPin;
}

interface Landing {
	input: PinnedInput;
	journal: LandJournal;
	path: string;
}

export function applyLanding(input: LandApplyInput): Promise<LandReport> {
	return withLandLease(input.projectDir, input.runId, () => applyPinned(input));
}

// The pin is read again under the lease, after any recovery: whatever moved it since the review,
// this recovery included, a head other than the reviewed one is refused.
async function applyPinned(input: LandApplyInput): Promise<LandReport> {
	const { expectHead, projectDir, runId } = input;
	const stopped = await recoverPublication(projectDir, runId);
	if (stopped.length > 0) {
		return refuse(
			`publishing held run ${runId} was cut short and can't be finished; nothing landed`,
			...describeStopped(expectHead, stopped),
		);
	}
	const pin = await findHeldPin(projectDir, runId);
	if (pin === undefined) return refuse(noHeldRun(projectDir, runId));
	if (expectHead !== pin.head)
		return refuse(`--head ${expectHead} is not the held head ${pin.head}`);
	return applyLeased({ ...input, pin });
}

async function applyLeased(input: PinnedInput): Promise<LandReport> {
	const path = await journalPath(input.projectDir, input.pin.runId);
	if (path === undefined) return refuse('the git directory could not be found');
	if ((await landingOf(input.projectDir, input.pin.runId)) !== undefined)
		return finishLanded(input, path);

	const journal = await readJournal(path);
	if (journal === 'unreadable')
		return refuse(`the landing journal ${path} is unreadable; nothing changed`);
	return journal === 'absent' ? landFresh(input, path) : recover({ input, journal, path });
}

// Cleanup, then the journal and the held pin file go: the landing is recorded, so nothing is left
// that a later land could misread.
async function finishCleanup(input: PinnedInput, path: string): Promise<string[]> {
	const cleanup = await cleanUpLanding(input.projectDir, input.pin);
	await removeJournal(path);
	await removeHeldPinFile(input.projectDir, input.pin.runId);
	return cleanup;
}

// Already recorded: main is left alone, and only cleanup of what's still provably its own runs.
async function finishLanded(input: PinnedInput, path: string): Promise<LandReport> {
	const cleanup = await finishCleanup(input, path);
	return {
		lines: [`run ${input.pin.runId} was already landed at ${input.pin.head}`, ...cleanup],
		ok: true,
	};
}

async function freshBlock(input: PinnedInput): Promise<Destination | string> {
	const status = await statusLines(input.projectDir);
	if (status === undefined) return 'the project checkout status could not be read';
	if (status.length > 0) return `the project checkout is dirty (${status.length} change(s))`;
	const dest = await readDestination(input.projectDir);
	if (typeof dest === 'string') return dest;
	if (dest.ref !== input.expectRef.ref || dest.tip !== input.expectRef.tip) {
		return `the destination is ${dest.ref} at ${dest.tip}, not the checked ${input.expectRef.ref}=${input.expectRef.tip}; run the check again`;
	}
	return (await landingBlock(input.projectDir, input.pin, dest)) ?? dest;
}

async function landFresh(input: PinnedInput, path: string): Promise<LandReport> {
	const dest = await freshBlock(input);
	if (typeof dest === 'string') return refuse(dest, 'nothing changed');
	const previousTree = await treeOf(input.projectDir, dest.tip);
	const headTree = await treeOf(input.projectDir, input.pin.head);
	if (previousTree === undefined || headTree === undefined)
		return refuse('a landing tree could not be read; nothing changed');
	const { head, runId } = input.pin;
	const journal: LandJournal = {
		head,
		headTree,
		phase: 'prepared',
		previousTip: dest.tip,
		previousTree,
		ref: dest.ref,
		runId,
		startedAt: new Date().toISOString(),
	};
	await writeJournal(path, journal);
	return updateTree({ input, journal, path });
}

/** Two-tree `read-tree -m -u`: moves the index and work tree from one commit's tree to another's. */
function readTree(dir: string, from: string, to: string): ReturnType<typeof changeGit> {
	return changeGit(dir, ['read-tree', '-m', '-u', from, to]);
}

async function updateTree(landing: Landing): Promise<LandReport> {
	const { input, journal, path } = landing;
	const result = await readTree(input.projectDir, journal.previousTip, journal.head);
	if (result.code !== 0)
		return afterFailedStep(landing, `git read-tree failed (${result.stderr})`);
	await advanceJournal(path, journal, 'tree-updated');
	input.seam?.('tree-updated');
	return updateRef(landing);
}

// Whether git is in the state read-tree leaves: the journal's ref checked out at the previous tip,
// with the head tree in a clean index and work tree. With equal trees that reads as nothing changed.
async function readyForRef(landing: Landing): Promise<boolean> {
	const { input, journal } = landing;
	const state = classifyLandState(journal, await readLandFacts(input.projectDir, journal));
	if (state === 'after-read-tree') return true;
	return state === 'nothing-changed' && journal.previousTree === journal.headTree;
}

// The write names the journal's ref, so no other ref can move, and only from the checked tip. Git
// can't check HEAD and update its branch in one transaction (Roger #102262, option A), so a person
// switching the checkout between the last check and the write can leave the ref moved under
// another checkout. That is an incomplete landing: success needs the whole after-update-ref state
// (HEAD naming the ref, at the head, head tree in a clean index and work tree); anything else keeps
// the journal, with no rollback, no cleanup and nothing recorded.
async function updateRef(landing: Landing): Promise<LandReport> {
	const { input, journal, path } = landing;
	if (!(await readyForRef(landing)))
		return keepJournal(landing, 'the checkout is no longer in the state read-tree left');
	input.seam?.('ref-ready');
	const result = await changeGit(input.projectDir, [
		'update-ref',
		'--no-deref',
		'-m',
		`aidd land ${journal.runId}`,
		journal.ref,
		journal.head,
		journal.previousTip,
	]);
	if (result.code !== 0) return afterFailedRef(landing, result.stderr);
	const landed = await readLandFacts(input.projectDir, journal);
	if (classifyLandState(journal, landed) !== 'after-update-ref') {
		const tip = (await commitOf(input.projectDir, journal.ref)) ?? 'unreadable';
		const moved = `${journal.ref} went from ${journal.previousTip} to ${tip}`;
		const reason = `${moved}, but the checkout is not in the landed state`;
		return keepJournal(landing, `${reason}; nothing is recorded, rolled back or cleaned up`);
	}
	await advanceJournal(path, journal, 'ref-updated');
	input.seam?.('ref-updated');
	return recordLanding(landing);
}

// The tree goes back only while git is provably in the state read-tree left; otherwise someone
// changed the checkout, and putting a tree back over it would be a guess.
async function afterFailedRef(landing: Landing, stderr: string): Promise<LandReport> {
	const { input, journal } = landing;
	const failed = `git update-ref failed (${stderr})`;
	if (!(await readyForRef(landing)))
		return keepJournal(
			landing,
			`${failed}; the checkout changed, so the tree was not put back`,
		);
	const back = await readTree(input.projectDir, journal.head, journal.previousTip);
	const tree =
		back.code === 0 ? 'the tree was put back' : `putting the tree back failed (${back.stderr})`;
	return afterFailedStep(landing, `${failed}; ${tree}`);
}

// One durable, readable landing line, once; why not, when it couldn't be written. The journal stays
// until it is, so the next apply records it before anything is cleaned up.
async function writeLandingLine(landing: Landing): Promise<string | undefined> {
	const { input, journal } = landing;
	try {
		if ((await landingOf(input.projectDir, input.pin.runId)) !== undefined) return undefined;
		const { head, previousTip, ref, runId } = journal;
		const { settled } = input.pin;
		const landed = { at: new Date().toISOString(), head, previousTip, ref, runId };
		const event = settled === undefined ? landed : { ...landed, settled };
		await appendLanding(input.projectDir, event);
		return undefined;
	} catch (err) {
		return err instanceof Error ? err.message : String(err);
	}
}

async function recordLanding(landing: Landing): Promise<LandReport> {
	const { input, journal, path } = landing;
	const { head, previousTip, ref } = journal;
	const unrecorded = await writeLandingLine(landing);
	if (unrecorded !== undefined)
		return keepJournal(landing, `the landing could not be recorded (${unrecorded})`);
	await advanceJournal(path, journal, 'landed');
	input.seam?.('landed');
	const cleanup = await finishCleanup(input, path);
	const landed = `landed ${input.pin.branch} at ${head} on ${ref} (was ${previousTip})`;
	const next = 'next: complete the record with a pinned aidd records change';
	return { lines: [landed, ...cleanup, next], ok: true };
}

// A failed step leaves the journal unless git is provably back where it started.
async function afterFailedStep(landing: Landing, reason: string): Promise<LandReport> {
	const { input, journal, path } = landing;
	const facts = await readLandFacts(input.projectDir, journal);
	if (classifyLandState(journal, facts) === 'nothing-changed') {
		await removeJournal(path);
		return refuse(reason, 'nothing changed');
	}
	return keepJournal(landing, reason);
}

async function keepJournal(landing: Landing, reason: string): Promise<LandReport> {
	const { input, journal, path } = landing;
	const facts = await readLandFacts(input.projectDir, journal);
	return refuse(
		reason,
		`the journal ${path} is kept; the state against it:`,
		...describeLandFacts(journal, facts),
	);
}

function recoveryMismatch(input: PinnedInput, journal: LandJournal): string | undefined {
	if (journal.runId !== input.pin.runId || journal.head !== input.pin.head) {
		return `the landing journal is for ${journal.runId} at ${journal.head}, not the held ${input.pin.runId} at ${input.pin.head}`;
	}
	const { expectRef } = input;
	if (expectRef.ref === journal.ref && expectRef.tip === journal.previousTip) return undefined;
	return `--expect-ref ${expectRef.ref}=${expectRef.tip} is not the journal's ${journal.ref}=${journal.previousTip}; run the check`;
}

async function recover(landing: Landing): Promise<LandReport> {
	const { input, journal, path } = landing;
	const mismatch = recoveryMismatch(input, journal);
	if (mismatch !== undefined) return refuse(mismatch, 'nothing changed');
	const facts = await readLandFacts(input.projectDir, journal);
	switch (classifyLandState(journal, facts)) {
		case 'after-read-tree':
			return updateRef(landing);
		case 'after-update-ref':
			return recordLanding(landing);
		case 'nothing-changed':
			return landFresh(input, path);
		default:
			return refuse(
				`an interrupted landing left an unknown state; the journal ${path} is kept:`,
				...describeLandFacts(journal, facts),
			);
	}
}
